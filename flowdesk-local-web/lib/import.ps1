# Importing rows from outside (Schema v2 constraint data-import). The screen reads a CSV or JSON
# file and turns it into plain rows: the names of a title, a version, a task and a language, and
# values for their fields; or records of work, each the work of one member on one day. This file
# finds each row by those names, makes what is missing, changes what differs, and keeps a record
# of every import. Every save goes through Save-Record, so the rules of the screens hold for
# imported values too. It also lists the new files of the folders that are checked by themselves.

# True while an import is saving: the operation files it writes say so, and the list of updates
# by other members leaves them out.
$script:ImportOrigin = $false
# True while an import writes its own record; nothing else may write one.
$script:ImportWrite = $false
# What an import that is sent in parts has counted so far, until its last part comes (Invoke-DataImport).
$script:ImportCarry = $null
$script:ImportRowLimit = 5000
$script:ImportProblemLimit = 200
$script:ImportLevels = @('Title', 'Version', 'Task', 'LanguageRow')
# What an import never sets: the keys that tie a row to its place, what the server keeps itself,
# what has a screen of its own, and amounts of money.
$script:ImportBlockedFields = @('id', 'name', 'titleId', 'versionId', 'taskId', 'languageOptionId', 'sortOrder',
  'createdAt', 'createdByMemberId', 'updatedAt', 'updatedByMemberId', 'archivedAt', 'deletedAt',
  'color', 'visibility', 'budget', 'manualBreakdownKnown', 'actualMinutesAdjustment')
# The names the screen gives the four states (this file is kept to ASCII, so they are spelled
# by their code points): not started, in progress, on hold, done.
$script:ImportStatusNames = @{}
$script:ImportStatusNames[(-join [char[]]@(0x672A, 0x7740, 0x624B))] = 'todo'
$script:ImportStatusNames[(-join [char[]]@(0x9032, 0x884C, 0x4E2D))] = 'progress'
$script:ImportStatusNames[(-join [char[]]@(0x4FDD, 0x7559))] = 'hold'
$script:ImportStatusNames[(-join [char[]]@(0x5B8C, 0x4E86))] = 'done'

function Get-ImportKey([string]$text) {
  if (-not $text) { return '' }
  return $text.Normalize([Text.NormalizationForm]::FormKC).Trim().ToLowerInvariant()
}

# The fields an import may set, as the screen lists them: "Entity.field", with their labels.
function Get-ImportTargets {
  $targets = @()
  foreach ($entity in $script:ImportLevels) {
    $definition = $script:StoreSchema.entities[$entity]
    foreach ($field in @($definition.fields)) {
      $key = [string]$field.key
      if ($key -in $script:ImportBlockedFields) { continue }
      if ($entity -eq 'LanguageRow' -and $key -in $script:StoreRetiredLanguageFields) { continue }
      $targets += ,@{ key="$entity.$key"; entity=$entity; field=$key; label=[string]$field.label; type=[string]$field.type;
        entityLabel=[string]$definition.label }
    }
  }
  return @{ targets=$targets; rowLimit=$script:ImportRowLimit }
}

function Assert-ImportAdmin($state, [string]$memberId) {
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  if ((Test-AnyAdmin $state) -and -not (Test-MemberAdmin $state $memberId)) {
    throw 'BAD_REQUEST:Only an administrator can import data'
  }
  Assert-AdminAction $state $memberId
}

# A number as people write it in a sheet: thousands separators, full-width digits, a percent sign.
function ConvertTo-ImportNumber($raw, [bool]$percent = $false) {
  if ($raw -is [int] -or $raw -is [long] -or $raw -is [double] -or $raw -is [decimal]) { return $raw }
  if ($raw -isnot [string]) { return $null }
  $digits = $raw.Normalize([Text.NormalizationForm]::FormKC).Trim().Replace(',', '').Replace(' ', '')
  if ($percent -and $digits.EndsWith('%')) { $digits = $digits.TrimEnd('%') }
  $number = [double]0
  if (-not [double]::TryParse($digits, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) {
    return $null
  }
  if ($number -eq [Math]::Floor($number) -and [Math]::Abs($number) -lt [int]::MaxValue) { return [int]$number }
  return $number
}

# A date as people write it: with hyphens, slashes or dots, eight digits, or year-month-day in Japanese.
function ConvertTo-ImportDate($raw) {
  if ($raw -is [datetime]) { return $raw.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) }
  if ($raw -isnot [string]) { return $null }
  $text = $raw.Normalize([Text.NormalizationForm]::FormKC).Trim()
  $plain = $text.Replace([string][char]0x5E74, '/').Replace([string][char]0x6708, '/').Replace([string][char]0x65E5, '')
  # A date with a time of day behind it (an export of a system) keeps its day.
  if ($plain -match '^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[T ]') { $plain = $Matches[1] }
  $parsed = [datetime]::MinValue
  $formats = [string[]]@('yyyy-MM-dd', 'yyyy-M-d', 'yyyy/M/d', 'yyyy/MM/dd', 'yyyy.M.d', 'yyyyMMdd')
  if (-not [datetime]::TryParseExact($plain, $formats, [Globalization.CultureInfo]::InvariantCulture,
      [Globalization.DateTimeStyles]::None, [ref]$parsed)) { return $null }
  return $parsed.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
}

# The member of this name who is in use, or nothing.
function Find-ImportMember($state, $raw) {
  $wanted = Get-ImportKey ([string]$raw)
  if (-not $wanted -or -not $state.records.Member) { return $null }
  foreach ($entry in $state.records.Member.Values) {
    if ($entry.record.active -ne $false -and (Get-ImportKey ([string]$entry.record.displayName)) -eq $wanted) { return $entry }
  }
  return $null
}

# The member of this login name who is in use, or nothing.
function Find-ImportMemberByLogin($state, $raw) {
  $wanted = ([string]$raw).Trim()
  if (-not $wanted -or -not $state.records.Member) { return $null }
  foreach ($entry in $state.records.Member.Values) {
    if ($entry.record.active -ne $false -and [string]::Equals(([string]$entry.record.loginName).Trim(), $wanted, [StringComparison]::OrdinalIgnoreCase)) { return $entry }
  }
  return $null
}

# A value of the file as the value its field takes: a number, a date, a member by name, a status
# by its name on the screen.
# What the Schema says of a field of a row, looked up in a list made once: going through the
# fields of the entity for every value of every line took most of the time of a trial run of a
# sheet with fifty columns (2026-11-21).
$script:ImportFieldDefinitions = $null
$script:ImportFieldSchema = $null
function Get-ImportFieldDefinition([string]$entity, [string]$field) {
  if ($null -eq $script:ImportFieldDefinitions -or -not [object]::ReferenceEquals($script:ImportFieldSchema, $script:StoreSchema)) {
    $found = @{}
    foreach ($level in $script:ImportLevels) {
      foreach ($definition in @($script:StoreSchema.entities[$level].fields)) { $found["$level.$([string]$definition.key)"] = $definition }
    }
    $script:ImportFieldDefinitions = $found
    $script:ImportFieldSchema = $script:StoreSchema
  }
  return $script:ImportFieldDefinitions["$entity.$field"]
}

function ConvertTo-ImportValue($state, [string]$entity, [string]$field, $raw) {
  $definition = Get-ImportFieldDefinition $entity $field
  $type = [string]$definition.type
  $base = $type.TrimEnd('?')
  $failure = "BAD_REQUEST:Invalid value for $field ($type)"
  if ($raw -is [bool]) { throw $failure }
  if ($base -match '^(number|integer|positive integer|Count|Minutes|Hours|Percent)$') {
    $number = ConvertTo-ImportNumber $raw ($base -eq 'Percent')
    if ($null -eq $number) { throw $failure }
    return $number
  }
  if ($raw -is [int] -or $raw -is [long] -or $raw -is [double] -or $raw -is [decimal]) { $raw = ([string]$raw) }
  if ($raw -isnot [string]) { throw $failure }
  $text = $raw.Normalize([Text.NormalizationForm]::FormKC).Trim()
  if ($base -eq 'Date') {
    $date = ConvertTo-ImportDate $text
    if (-not $date) { throw $failure }
    return $date
  }
  if ($base -eq 'Id' -and $definition.refId -eq 'Member.id') {
    $member = Find-ImportMember $state $text
    if (-not $member) { throw 'BAD_REQUEST:No member of this name' }
    return [string]$member.record.id
  }
  if ($base.Contains(' | ')) {
    $options = @($base.Split('|') | ForEach-Object { $_.Trim() })
    foreach ($option in $options) { if ($option -ceq $text) { return $option } }
    if ($script:ImportStatusNames.ContainsKey($text)) { return $script:ImportStatusNames[$text] }
    throw $failure
  }
  return $text
}

function Test-ImportArchived($state, [string]$entity, $record) {
  $kind = $entity
  $current = $record
  while ($current) {
    if ($current.archivedAt) { return $true }
    $above = $script:StoreHierarchy[$kind]
    if (-not $above.parent) { return $false }
    $parentId = [string]$current[$above.parentKey]
    $kind = $above.parent
    $current = if ($state.records[$kind] -and $state.records[$kind][$parentId]) { $state.records[$kind][$parentId].record } else { $null }
  }
  return $false
}

# The row of this name below its parent, or nothing. A language row is named by its language.
# Two rows may have the same name (a row that was copied keeps its language): the name then
# cannot say which one is meant, and the line is refused rather than written to either. Where
# only one of them is not archived, that one is meant.
function Find-ImportRow($state, [string]$entity, [string]$parentId, [string]$nameKey) {
  if (-not $state.records[$entity]) { return $null }
  $parentKey = $script:StoreHierarchy[$entity].parentKey
  $found = @()
  foreach ($entry in $state.records[$entity].Values) {
    $record = $entry.record
    if ($parentKey -and [string]$record[$parentKey] -ne $parentId) { continue }
    $own = if ($entity -eq 'LanguageRow') { [string]$record.languageOptionId } else { Get-ImportKey ([string]$record.name) }
    if ($own -eq $nameKey) { $found += ,$entry }
  }
  if ($found.Count -le 1) { return $found[0] }
  $open = @()
  foreach ($entry in $found) { if (-not $entry.record.archivedAt) { $open += ,$entry } }
  if ($open.Count -eq 1) { return $open[0] }
  throw 'BAD_REQUEST:More than one row has this name'
}

function Find-ImportLanguage($state, [string]$nameKey) {
  if (-not $state.records.LanguageOption) { return $null }
  foreach ($entry in $state.records.LanguageOption.Values) {
    if (-not $entry.record.deletedAt -and (Get-ImportKey ([string]$entry.record.label)) -eq $nameKey) { return $entry }
  }
  return $null
}

# Follows the names of one line from the title down, making the rows that are missing and
# changing the values that differ. $run holds what the whole import shares: the state as it is
# now, the member, whether anything is saved, and the counts. Answers the row the line ends at:
# its level, its ID ("new:..." in a trial run for a row that would be made) and its title.
function Resolve-ImportLine($run, $names, $values) {
  $depth = 0
  foreach ($entity in $script:ImportLevels) { if ((Get-ImportKey $names[$entity])) { $depth++ } else { break } }
  if ($depth -eq 0) { throw 'BAD_REQUEST:The title name is required' }
  for ($at = $depth; $at -lt $script:ImportLevels.Count; $at++) {
    if ((Get-ImportKey $names[$script:ImportLevels[$at]])) { throw 'BAD_REQUEST:A name is given below an empty name' }
  }
  foreach ($entity in @($values.Keys)) {
    if ([array]::IndexOf($script:ImportLevels, [string]$entity) -ge $depth) { throw 'BAD_REQUEST:A value is given for a row the line does not name' }
  }
  $parentId = ''
  $titleId = ''
  $path = ''
  $entity = ''
  for ($at = 0; $at -lt $depth; $at++) {
    $entity = $script:ImportLevels[$at]
    $name = ([string]$names[$entity]).Trim()
    $nameKey = Get-ImportKey $name
    $languageEntry = $null
    if ($entity -eq 'LanguageRow') {
      $languageEntry = Find-ImportLanguage $run.state $nameKey
      if (-not $languageEntry) {
        if ($run.apply) {
          $languageEntry = Save-Record @{ entity='LanguageOption'; memberId=$run.memberId; data=@{ label=$name; active=$true } }
          $run.state = Get-StoreState
        }
        if (-not $run.languagesAdded.Contains($name)) { [void]$run.languagesAdded.Add($name) }
      }
      $nameKey = if ($languageEntry) { [string]$languageEntry.record.id } else { "new:$nameKey" }
    }
    $path = "$path|$nameKey"
    $entry = if ($parentId.StartsWith('new:')) { $null } else { Find-ImportRow $run.state $entity $parentId $nameKey }
    $wanted = if ($values.ContainsKey($entity)) { $values[$entity] } else { @{} }
    # The order of the dates is checked here too, so that a trial run already says so.
    foreach ($pair in @(@('startDate', 'dueDate'), @('actualStartDate', 'actualEndDate'))) {
      $first = if ($wanted.ContainsKey($pair[0])) { $wanted[$pair[0]] } elseif ($entry) { $entry.record[$pair[0]] } else { $null }
      $last = if ($wanted.ContainsKey($pair[1])) { $wanted[$pair[1]] } elseif ($entry) { $entry.record[$pair[1]] } else { $null }
      if (($wanted.ContainsKey($pair[0]) -or $wanted.ContainsKey($pair[1])) -and $first -and $last -and [string]$first -gt [string]$last) {
        throw "BAD_REQUEST:$($pair[0]) must not be after $($pair[1])"
      }
    }
    $mark = "$entity$path"
    if ($entry) {
      $record = $entry.record
      $patch = @{}
      foreach ($field in @($wanted.Keys)) {
        if (-not (Test-SameValue $record[$field] $wanted[$field])) { $patch[$field] = $wanted[$field] }
      }
      if ($patch.Count -gt 0) {
        if (Test-ImportArchived $run.state $entity $record) { throw 'BAD_REQUEST:An archived record cannot be changed' }
        if ($run.apply) {
          $patch['id'] = [string]$record.id
          $scope = if ($entity -eq 'Title') { [string]$record.id } else { $titleId }
          Save-Record @{ entity=$entity; memberId=$run.memberId; titleId=$scope; baseEventId=$entry.headEventId; data=$patch } | Out-Null
          $run.state = Get-StoreState
        }
        # A row is counted once, however many lines name it; a change outweighs "as it is".
        if ($run.touched[$mark] -eq 'unchanged') { $run.counts[$entity].unchanged--; $run.touched.Remove($mark) }
        if (-not $run.touched.ContainsKey($mark)) { $run.counts[$entity].updated++; $run.touched[$mark] = 'updated' }
      } elseif (-not $run.touched.ContainsKey($mark)) { $run.counts[$entity].unchanged++; $run.touched[$mark] = 'unchanged' }
      $parentId = [string]$record.id
      if ($entity -eq 'Title') { $titleId = $parentId }
    } else {
      # Nothing of this name below its parent: the row is made, with the values of the line.
      if ($at -gt 0 -and -not $parentId.StartsWith('new:')) {
        $above = $run.state.records[$script:ImportLevels[$at - 1]][$parentId].record
        if (Test-ImportArchived $run.state $script:ImportLevels[$at - 1] $above) { throw 'BAD_REQUEST:A record cannot be added under an archived record' }
      }
      if ($run.apply) {
        $data = @{}
        foreach ($field in @($wanted.Keys)) { $data[$field] = $wanted[$field] }
        if ($entity -eq 'LanguageRow') { $data['languageOptionId'] = [string]$languageEntry.record.id } else { $data['name'] = $name }
        $parentKey = $script:StoreHierarchy[$entity].parentKey
        if ($parentKey) { $data[$parentKey] = $parentId }
        $saved = Save-Record @{ entity=$entity; memberId=$run.memberId; titleId=$titleId; data=$data }
        $run.state = Get-StoreState
        $parentId = [string]$saved.record.id
        if ($entity -eq 'Title') { $titleId = $parentId }
        $run.counts[$entity].created++
        $run.touched[$mark] = 'created'
      } else {
        # In a trial run nothing is saved, so what an earlier line would have made is remembered.
        if (-not $run.touched.ContainsKey($mark)) { $run.touched[$mark] = 'created'; $run.counts[$entity].created++ }
        $parentId = "new:$path"
      }
    }
  }
  return @{ entity=$entity; id=$parentId; titleId=$titleId }
}

# A line that names its row by its id instead of by names. It is a language row unless the line
# says another level (entity): the files of other tools, which know the rows by the ids of the
# list written for them (Schema v2 constraint data-exchange). Only values of the row itself
# are taken, and nothing is made. clearFields: fields of the row that are emptied.
# date: the day the values of a language row are of (the daily file of another tool). They are
# recorded for that day and not for today, and the row takes them where no later day holds the
# same value: what a row has now is what it measured last (constraint language-row-day). A
# value that a later day holds is recorded for its own day only, and the row stays as it is.
function Import-RowById($run, $row, $allowed) {
  $rowId = [string]$row.rowId
  $entity = if ($row.entity) { [string]$row.entity } else { 'LanguageRow' }
  if ($entity -cnotin $script:ImportLevels) { throw 'BAD_REQUEST:Unknown import field' }
  $entry = if ($run.state.records[$entity]) { $run.state.records[$entity][$rowId] } else { $null }
  if (-not $entry) { throw $(if ($entity -eq 'LanguageRow') { 'BAD_REQUEST:The language row was not found' } else { 'BAD_REQUEST:The row was not found' }) }
  $record = $entry.record
  $day = ''
  if ($null -ne $row['date'] -and "$($row['date'])".Trim()) {
    $day = [string](ConvertTo-ImportDate $row['date'])
    if (-not $day -or $entity -ne 'LanguageRow') { throw 'BAD_REQUEST:date must be a valid date (yyyy-MM-dd)' }
  }
  $patch = @{}
  $wanted = @{}
  $given = if ($row.values -is [System.Collections.IDictionary]) { $row.values } else { @{} }
  foreach ($key in @($given.Keys)) {
    $raw = $given[$key]
    if ($null -eq $raw -or ($raw -is [string] -and -not $raw.Trim())) { continue }
    $target = $allowed[[string]$key]
    if (-not $target -or $target.entity -ne $entity) { throw 'BAD_REQUEST:Unknown import field' }
    $value = ConvertTo-ImportValue $run.state $entity $target.field $raw
    $wanted[$target.field] = $value
    if (-not (Test-SameValue $record[$target.field] $value)) { $patch[$target.field] = $value }
  }
  # What is recorded for the day alone, under the names the day record has.
  $dayOnly = @{}
  $keepTotal = $false
  if ($day) {
    $parts = @($script:RowDayBreakdownFields | Where-Object { $wanted.ContainsKey($_) })
    if ($parts.Count -gt 0 -and $parts.Count -lt $script:RowDayBreakdownFields.Count) {
      throw 'BAD_REQUEST:The breakdown of the proposed count is given whole or not at all'
    }
    $later = Test-LaterRowDay $run.state $rowId $day
    if ($later.progress -and $wanted.ContainsKey('currentProgressPercent')) {
      $dayOnly['progressPercent'] = $wanted['currentProgressPercent']
      $patch.Remove('currentProgressPercent')
    }
    if ($later.proposed -and $parts.Count -gt 0) {
      $sum = 0
      foreach ($key in $parts) { $dayOnly[$key] = $wanted[$key]; $sum += $wanted[$key]; $patch.Remove($key) }
      $dayOnly['proposedTotal'] = $sum
      $keepTotal = $true
    }
    $counted = @($script:RowDayCountFields | Where-Object { $wanted.ContainsKey($_) })
    foreach ($key in @((Get-RowDayLaterFields $run.state $rowId $day $counted).Keys)) { $dayOnly[$key] = $wanted[$key]; $patch.Remove($key) }
  }
  # Read by its key: ".clear" of a table would be its method of that name.
  foreach ($key in @($row['clearFields'])) {
    if (-not $key) { continue }
    $target = $allowed["$entity.$key"]
    if (-not $target -or -not ([string]$target.type).EndsWith('?')) { throw 'BAD_REQUEST:Unknown import field' }
    # The total a later day left on the row is that day's, and stays.
    if ($keepTotal -and $target.field -eq 'currentProposedTotal') { continue }
    if (-not $patch.ContainsKey($target.field) -and $null -ne $record[$target.field] -and "$($record[$target.field])" -ne '') { $patch[$target.field] = $null }
  }
  $dayChanged = ($dayOnly.Count -gt 0 -and (Test-LanguageRowDayDiffers $run.state $rowId $day $dayOnly))
  $mark = "$entity|id|$rowId"
  if ($patch.Count -eq 0 -and -not $dayChanged) {
    if (-not $run.touched.ContainsKey($mark)) { $run.counts[$entity].unchanged++; $run.touched[$mark] = 'unchanged' }
    return
  }
  if (Test-ImportArchived $run.state $entity $record) { throw 'BAD_REQUEST:An archived record cannot be changed' }
  if ($run.apply) {
    if ($patch.Count -gt 0) {
      $patch['id'] = $rowId
      # What changes of the row is recorded for the day the file is of.
      if ($day) { $script:RowDayDate = $day }
      try {
        Save-Record @{ entity=$entity; memberId=$run.memberId; titleId=[string]$entry.titleId; baseEventId=$entry.headEventId; data=$patch } | Out-Null
      } finally { $script:RowDayDate = $null }
    }
    if ($dayChanged) { Set-LanguageRowDayValues $rowId $day $dayOnly $run.memberId | Out-Null }
    $run.state = Get-StoreState
  }
  if ($run.touched[$mark] -eq 'unchanged') { $run.counts[$entity].unchanged--; $run.touched.Remove($mark) }
  if (-not $run.touched.ContainsKey($mark)) { $run.counts[$entity].updated++; $run.touched[$mark] = 'updated' }
}

# One line of plain rows: the values of the fields, by the row they belong to.
function Import-RowLine($run, $row, $allowed) {
  if ($row.rowId) { Import-RowById $run $row $allowed; return }
  $names = @{ Title=[string]$row.title; Version=[string]$row.version; Task=[string]$row.task; LanguageRow=[string]$row.language }
  $values = @{}
  $given = if ($row.values -is [System.Collections.IDictionary]) { $row.values } else { @{} }
  foreach ($key in @($given.Keys)) {
    $raw = $given[$key]
    if ($null -eq $raw -or ($raw -is [string] -and -not $raw.Trim())) { continue }
    $target = $allowed[[string]$key]
    if (-not $target) { throw 'BAD_REQUEST:Unknown import field' }
    if (-not $values.ContainsKey($target.entity)) { $values[$target.entity] = @{} }
    $values[$target.entity][$target.field] = ConvertTo-ImportValue $run.state $target.entity $target.field $raw
  }
  Resolve-ImportLine $run $names $values | Out-Null
}

# Whether a daily record was made by an import (its first save says so).
function Test-ImportedRecord($state, [string]$entity, [string]$id) {
  Complete-StateHistory $state
  foreach ($version in @($state.history["$entity|$id"])) {
    if (@($version.parents).Count -eq 0) { return ([string]$version.origin -eq 'import') }
  }
  return $false
}

# One record of work: what a member did on a language row on one day. It becomes a submitted
# daily record under that member (constraint data-import). The record an earlier import made for
# the same member, row and day is changed; where the member recorded that work themselves, the
# line is left out, so that their hours are not counted twice.
function Get-ImportWorkIndex($run) {
  if ($null -ne $run.workIndex) { return $run.workIndex }
  $index = @{}
  if ($run.state.records.DailyWorkEntry) {
    foreach ($entry in $run.state.records.DailyWorkEntry.Values) {
      $key = Get-ImportWorkKey $entry.record
      if (-not $key) { continue }
      if (-not $index.ContainsKey($key)) { $index[$key] = New-Object System.Collections.ArrayList }
      [void]$index[$key].Add([string]$entry.record.id)
    }
  }
  $run.workIndex = $index
  return $index
}

# What makes two records of work the same work: the member, the day, and the language row, or
# for indirect work what it was. Nothing for a cancelled record.
function Get-ImportWorkKey($record) {
  if ($record.voidedAt) { return '' }
  if ($record.kind -eq 'indirect') { return "i|$($record.memberMemberId)|$($record.workDate)|$(Get-ImportKey ([string]$record.indirectWorkName))" }
  return "d|$($record.memberMemberId)|$($record.workDate)|$($record.languageRowId)"
}

function Import-WorkLine($run, $item) {
  $names = @{ Title=[string]$item.title; Version=[string]$item.version; Task=[string]$item.task; LanguageRow=[string]$item.language }
  # The language row by its id (the files of other tools, constraint data-exchange), or by the four names.
  $rowId = [string]$item.languageRowId
  # Work that belongs to no title (indirect work) says what it was, and names no row.
  $indirect = ([string]$item.indirectWorkName).Trim()
  if ($indirect) {
    if ($rowId -or (Get-ImportKey $names.Title) -or (Get-ImportKey $names.Version) -or (Get-ImportKey $names.Task) -or (Get-ImportKey $names.LanguageRow)) {
      throw 'BAD_REQUEST:A record of work is of a language row or of indirect work, not of both'
    }
    if ($indirect.Length -gt 200) { throw 'BAD_REQUEST:The name of indirect work is limited to 200 characters' }
  } elseif (-not $rowId -and -not (Get-ImportKey $names.LanguageRow)) { throw 'BAD_REQUEST:A record of work names its language row' }
  # The member by the login name, by the name, or by both; both must then be the same member.
  $member = $null
  if (([string]$item.loginName).Trim()) {
    $member = Find-ImportMemberByLogin $run.state $item.loginName
    if (-not $member) { throw 'BAD_REQUEST:No member of this login name' }
    if ((Get-ImportKey ([string]$item.member)) -and (Get-ImportKey ([string]$item.member)) -ne (Get-ImportKey ([string]$member.record.displayName))) {
      throw 'BAD_REQUEST:The name and the login name are not of the same member'
    }
  } else { $member = Find-ImportMember $run.state $item.member }
  if (-not $member) { throw 'BAD_REQUEST:No member of this name' }
  $workerId = [string]$member.record.id
  $date = ConvertTo-ImportDate $item.date
  if (-not $date) { throw 'BAD_REQUEST:workDate must be a valid date (yyyy-MM-dd)' }
  $minutes = $null
  if ($null -ne $item.minutes -and "$($item.minutes)".Trim()) { $minutes = ConvertTo-ImportNumber $item.minutes }
  elseif ($null -ne $item.hours -and "$($item.hours)".Trim()) {
    $hours = ConvertTo-ImportNumber $item.hours
    if ($null -ne $hours) { $minutes = [int][Math]::Round([double]$hours * 60) }
  } else { $minutes = 0 }
  # A line that gives no time does not take the time a record already has: the hours and the
  # text of a day may come from two files, in either order. A new record without a time has none.
  $timeGiven = (($null -ne $item.minutes -and "$($item.minutes)".Trim()) -or ($null -ne $item.hours -and "$($item.hours)".Trim()))
  if ($null -eq $minutes -or $minutes -lt 0 -or $minutes -gt 1440 -or $minutes -ne [Math]::Floor([double]$minutes)) {
    throw 'BAD_REQUEST:The time of imported work is 0 to 1440 whole minutes'
  }
  $wanted = @{}
  if ($timeGiven) { $wanted['minutes'] = [int]$minutes }
  if ($null -ne $item.proposedTotal -and "$($item.proposedTotal)".Trim()) {
    $number = ConvertTo-ImportNumber $item.proposedTotal
    if ($null -eq $number) { throw 'BAD_REQUEST:Invalid value for proposedTotalAtWorkDate (Count?)' }
    $wanted['proposedTotalAtWorkDate'] = $number
  }
  if ($null -ne $item.progress -and "$($item.progress)".Trim()) {
    $number = ConvertTo-ImportNumber $item.progress $true
    if ($null -eq $number) { throw 'BAD_REQUEST:Invalid value for progressAtWorkDate (Percent?)' }
    $wanted['progressAtWorkDate'] = $number
  }
  $text = ([string]$item.completedToday).Trim()
  if ($text) { $wanted['completedToday'] = $text }
  foreach ($field in @('blockers', 'tomorrowPlan')) {
    $note = ([string]$item[$field]).Trim()
    if ($note) { $wanted[$field] = $note }
  }
  if ($indirect) {
    # The count and the progress are those of a language row.
    if ($wanted.ContainsKey('proposedTotalAtWorkDate') -or $wanted.ContainsKey('progressAtWorkDate')) {
      throw 'BAD_REQUEST:Indirect work has no proposed count and no progress'
    }
    $place = @{ entity='DailyWorkEntry'; id=''; titleId='' }
  } elseif ($rowId) {
    $rowEntry = if ($run.state.records.LanguageRow) { $run.state.records.LanguageRow[$rowId] } else { $null }
    if (-not $rowEntry) { throw 'BAD_REQUEST:The language row was not found' }
    if (Test-ImportArchived $run.state 'LanguageRow' $rowEntry.record) { throw 'BAD_REQUEST:An archived record cannot be changed' }
    $place = @{ entity='LanguageRow'; id=[string]$rowEntry.record.id; titleId=[string]$rowEntry.titleId }
  } else {
    $place = Resolve-ImportLine $run $names @{}
    # The row the names lead to is refused when it is archived, like the row of an id: the work
    # would add to its hours, and its count and progress would be written to it (2026-12-20.
    # Until then only a line that named its row by the id was refused).
    $named = if ($run.state.records.LanguageRow -and -not $place.id.StartsWith('new:')) { $run.state.records.LanguageRow[$place.id] } else { $null }
    if ($named -and (Test-ImportArchived $run.state 'LanguageRow' $named.record)) { throw 'BAD_REQUEST:An archived record cannot be changed' }
  }
  # A record that gives the progress alone: the proposed total of the day is the one the row has
  # now (the app works it out; a file does not give it). With both, the record carries the values
  # of its day, so the progress reaches the overview and the weekly report shows its change.
  # The total is marked as not typed, so the record keeps the row's breakdown with it, and a
  # record made by an earlier import keeps the total it kept (constraint daily-work-current-values).
  # Where a later day holds the count the row has now, the record takes what its own day
  # measured, when that is on record (a file of an earlier day that is read late).
  $totalFromRow = $false
  if ($wanted.ContainsKey('progressAtWorkDate') -and -not $wanted.ContainsKey('proposedTotalAtWorkDate') -and
      -not $place.id.StartsWith('new:') -and $run.state.records.LanguageRow -and $run.state.records.LanguageRow[$place.id]) {
    $measured = $null
    if ((Test-LaterRowDay $run.state $place.id $date).proposed) { $measured = Get-LanguageRowDayRecord $run.state $place.id $date }
    if ($measured -and $null -ne $measured.proposedTotal) {
      $wanted['proposedTotalAtWorkDate'] = $measured.proposedTotal
      if (@($script:DailyBreakdownFields.Values | Where-Object { $null -eq $measured[[string]$_] }).Count -eq 0) {
        foreach ($field in @($script:DailyBreakdownFields.Keys)) { $wanted[[string]$field] = $measured[[string]$script:DailyBreakdownFields[$field]] }
      }
    } else {
      $current = $run.state.records.LanguageRow[$place.id].record
      $total = $current.currentProposedTotal
      if ($null -eq $total) {
        $total = 0
        foreach ($part in @('bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount')) { if ($current[$part] -is [ValueType]) { $total += $current[$part] } }
      }
      $wanted['proposedTotalAtWorkDate'] = $total
      $totalFromRow = $true
    }
  }
  $existing = $null
  $ownHand = $false
  $workKey = if ($indirect) { Get-ImportWorkKey @{ kind='indirect'; memberMemberId=$workerId; workDate=$date; indirectWorkName=$indirect } }
    else { Get-ImportWorkKey @{ kind='direct'; memberMemberId=$workerId; workDate=$date; languageRowId=$place.id } }
  if (($indirect -or -not $place.id.StartsWith('new:')) -and $run.state.records.DailyWorkEntry) {
    # Looked up in a list made once for the import: going through every daily record for every
    # line took most of the time of a large file.
    foreach ($workId in @((Get-ImportWorkIndex $run)[$workKey])) {
      if (-not $workId) { continue }
      $entry = $run.state.records.DailyWorkEntry[[string]$workId]
      if (-not $entry -or (Get-ImportWorkKey $entry.record) -ne $workKey) { continue }
      if (Test-ImportedRecord $run.state 'DailyWorkEntry' ([string]$workId)) { $existing = $entry } else { $ownHand = $true }
    }
  }
  if ($ownHand -and -not $existing) { throw 'BAD_REQUEST:The member recorded this work themselves' }
  if ($existing) {
    $patch = @{}
    foreach ($field in @($wanted.Keys)) {
      if ($field -eq 'proposedTotalAtWorkDate' -and $totalFromRow -and $null -ne $existing.record[$field]) { continue }
      if (-not (Test-SameValue $existing.record[$field] $wanted[$field])) { $patch[$field] = $wanted[$field] }
    }
    if ($patch.Count -eq 0) { $run.work.unchanged++; return }
    if ($run.apply) {
      $patch['id'] = [string]$existing.record.id
      $patch['status'] = 'submitted'
      Save-Record @{ entity='DailyWorkEntry'; memberId=$run.memberId; titleId=$place.titleId; baseEventId=$existing.headEventId; data=$patch } | Out-Null
      $run.state = Get-StoreState
    }
    $run.work.updated++
    return
  }
  if ($run.apply) {
    $data = @{ workDate=$date; memberMemberId=$workerId; status='submitted' }
    if ($indirect) { $data['kind'] = 'indirect'; $data['indirectWorkName'] = $indirect }
    else { $data['kind'] = 'direct'; $data['languageRowId'] = $place.id }
    foreach ($field in @($wanted.Keys)) { $data[$field] = $wanted[$field] }
    if ($totalFromRow) { $data['proposedWasInherited'] = $true }
    # A line may give the time alone: a record made by an import needs no text (Schema v2
    # constraint daily-work-submit), and the table of the hours shows none for it.
    if (-not $data.ContainsKey('completedToday')) { $data['completedToday'] = '' }
    if (-not $data.ContainsKey('minutes')) { $data['minutes'] = 0 }
    $saved = Save-Record @{ entity='DailyWorkEntry'; memberId=$run.memberId; titleId=$place.titleId; data=$data }
    $run.state = Get-StoreState
    $index = Get-ImportWorkIndex $run
    if (-not $index.ContainsKey($workKey)) { $index[$workKey] = New-Object System.Collections.ArrayList }
    [void]$index[$workKey].Add([string]$saved.record.id)
  }
  $run.work.created++
}

# Reads the rows of an import, and unless it is a trial run saves them. The answer is the same
# either way: how many titles, versions, tasks, language rows and daily records are made,
# changed or left as they are, and the lines that could not be taken, each with its reason.
function Invoke-DataImport($request) {
  $request = ConvertTo-Plain $request
  $memberId = [string]$request.memberId
  $state = Get-StoreState
  Assert-ImportAdmin $state $memberId
  $apply = ($request.dryRun -ne $true)
  $fileName = ([string]$request.fileName).Trim()
  if (-not $fileName -or $fileName.Length -gt 260) { throw 'BAD_REQUEST:fileName is required' }
  $fileHash = [string]$request.fileHash
  if ($fileHash -and $fileHash -notmatch '^[0-9a-fA-F]{64}$') { throw 'BAD_REQUEST:fileHash is a SHA-256 in hexadecimal' }
  $rows = @(if ($null -ne $request.rows) { $request.rows })
  $work = @(if ($null -ne $request.work) { $request.work })
  $failure = ([string]$request.failure).Trim()
  # The screen sends a large file in parts, so that it can show how far the import is: the parts
  # carry the same word (sequence), and every part but the last says that more follow (more).
  # The counts, the rows already counted and the lines that were refused go on from part to part,
  # and the record of the import is written with the last one, for the whole file. A part that
  # follows nothing known starts an import of its own.
  $sequence = ([string]$request.sequence).Trim()
  if ($sequence.Length -gt 64) { throw 'BAD_REQUEST:sequence is limited to 64 characters' }
  $more = ($sequence -and $request.more -eq $true)
  $carry = $null
  if ($sequence -and $script:ImportCarry -and $script:ImportCarry.id -eq $sequence -and
      $script:ImportCarry.memberId -eq $memberId -and $script:ImportCarry.apply -eq $apply) { $carry = $script:ImportCarry }
  else { $script:ImportCarry = $null }
  # A file that could not be read at all is recorded too, so that it is not tried again and again.
  # The last part of an import in parts may be empty: it only closes the import (after an error).
  $lineCount = $rows.Count + $work.Count
  if (-not $failure -and $lineCount -gt $script:ImportRowLimit) { throw 'BAD_REQUEST:An import holds 1 to 5000 rows' }
  if (-not $failure -and $lineCount -lt 1 -and -not ($carry -and -not $more)) { throw 'BAD_REQUEST:An import holds 1 to 5000 rows' }
  $allowed = @{}
  foreach ($target in (Get-ImportTargets).targets) { $allowed[$target.key] = $target }
  if ($carry) {
    # This part counts on copies: a part that fails writes nothing, and leaves what was kept as it was.
    $counts = @{}
    foreach ($entity in $script:ImportLevels) { $counts[$entity] = $carry.counts[$entity].Clone() }
    $run = @{ state=$state; memberId=$memberId; apply=$apply; fileName=$fileName; counts=$counts; touched=$carry.touched.Clone();
      work=$carry.work.Clone(); languagesAdded=(New-Object System.Collections.ArrayList (,@($carry.languagesAdded))); workIndex=$null }
    $problems = New-Object System.Collections.ArrayList (,@($carry.problems))
    $problemCount = [int]$carry.problemCount
    $linesBefore = [int]$carry.rowCount
    $before = $carry.before
  } else {
    $counts = @{}
    foreach ($entity in $script:ImportLevels) { $counts[$entity] = @{ created=0; updated=0; unchanged=0 } }
    $run = @{ state=$state; memberId=$memberId; apply=$apply; fileName=$fileName; counts=$counts; touched=@{};
      work=@{ created=0; updated=0; unchanged=0 }; languagesAdded=(New-Object System.Collections.ArrayList); workIndex=$null }
    $problems = New-Object System.Collections.ArrayList
    $problemCount = 0
    $linesBefore = 0
    $before = $null
    if ($fileHash -and $state.records.ImportRun) {
      foreach ($entry in $state.records.ImportRun.Values) {
        if ([string]$entry.record.fileHash -eq $fileHash -and ($null -eq $before -or [string]$entry.record.createdAt -gt $before)) {
          $before = [string]$entry.record.createdAt
        }
      }
    }
  }
  $script:ImportOrigin = $apply
  try {
    # The saves of one import are written together, as one file for each title (Start-StoreBatch
    # in lib/store.ps1): written one by one, every line would wait for all the files before it.
    if ($apply) {
      Start-StoreBatch
      $run.state = Get-StoreState
    }
    $index = 0
    foreach ($item in @($rows + $work)) {
      $index++
      $isWork = $index -gt $rows.Count
      $line = if ($item -is [System.Collections.IDictionary] -and $null -ne $item.line) { [int]$item.line } else { $index }
      try {
        if ($item -isnot [System.Collections.IDictionary]) { throw 'BAD_REQUEST:Invalid import row' }
        if ($isWork) { Import-WorkLine $run $item } else { Import-RowLine $run $item $allowed }
      } catch {
        $reason = [string]$_.Exception.Message
        if ($reason -notmatch '^(BAD_REQUEST|CONFLICT|FORBIDDEN):') { throw }
        # The administrator's password is asked for once, before anything is saved.
        if ($reason -like 'FORBIDDEN:*') { throw }
        $problemCount++
        if ($problems.Count -lt $script:ImportProblemLimit) {
          [void]$problems.Add(@{ line=$line; reason=($reason -replace '^(BAD_REQUEST|CONFLICT):', '') })
        }
        $run.state = Get-StoreState
      }
    }
    if ($apply) { Complete-StoreBatch | Out-Null }
  } finally {
    # An import that stops halfway (the password of the administrator is asked for, or an error
    # that is not of a line) writes nothing.
    if ($script:StoreBatch) { Stop-StoreBatch }
    $script:ImportOrigin = $false
  }
  $rowCount = $linesBefore + $lineCount
  $result = @{ counts=$counts; work=$run.work; languagesAdded=@($run.languagesAdded); problems=@($problems); problemCount=$problemCount;
    rowCount=$rowCount }
  if ($failure) { $result['failure'] = $failure.Substring(0, [Math]::Min(400, $failure.Length)) }
  $answer = @{ applied=$apply; result=$result; importedBefore=$before }
  if ($more) {
    # More parts follow: what was counted so far is kept for them, and nothing is recorded yet.
    $script:ImportCarry = @{ id=$sequence; memberId=$memberId; apply=$apply; counts=$counts; touched=$run.touched; work=$run.work;
      languagesAdded=$run.languagesAdded; problems=$problems; problemCount=$problemCount; rowCount=$rowCount; before=$before }
    $answer['more'] = $true
    return $answer
  }
  $script:ImportCarry = $null
  if ($apply) {
    $script:ImportWrite = $true
    try {
      $saved = Save-Record @{ entity='ImportRun'; memberId=$memberId; data=@{ sourceId=$null;
        fileName=$fileName; fileHash=$(if ($fileHash) { $fileHash.ToLowerInvariant() } else { $null });
        rowCount=$rowCount; result=$result } }
    } finally { $script:ImportWrite = $false }
    $answer['runId'] = [string]$saved.record.id
  }
  return $answer
}

# ---- checks run inside Save-RecordCore ---------------------------------------------------------
# (The saved ways of reading a file, and the folders that were checked with them, went on
# 2026-11-20: what other tools hand over is read from the folders of lib/exchange.ps1, and a file
# of the past is imported once, by hand.)

# The record of an import is written by the import alone, once.
function Assert-ImportRunRecord($current) {
  if (-not $script:ImportWrite -or $current) { throw 'BAD_REQUEST:The record of an import cannot be written or changed' }
}
