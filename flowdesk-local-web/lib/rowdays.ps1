# What a language row measured day by day (Schema v2 constraint language-row-day, entity
# LanguageRowDay). The progress, the proposed count with its breakdown, and the other counts of
# a language row are kept on the row as its values of now. Whenever one of them changes, the row
# is saved as before, and the new value is also recorded for the day it is of: today for a
# change of the row itself (typed in the overview, read from a file), the work date for a daily
# record. There is one record for a row and a day; a later change of the same day replaces only
# the values it brings. The overview still reads the row; the table of the rows over time reads
# these records.

# The counts a day keeps under the name the row has for them.
$script:RowDayCountFields = @('volume', 'checkOk', 'checkReview', 'checkPending', 'checkExcluded',
  'bugMistranslation', 'bugTypo', 'bugInconsistency', 'bugSpecQuestion', 'bugCreationStandard',
  'hpSubmitS', 'hpSubmitA', 'hpSubmitB', 'hpSubmitV', 'hpSubmitQ', 'hpSubmitOpinion',
  'hpFixS', 'hpFixA', 'hpFixB', 'hpFixV', 'hpFixQ', 'hpFixOpinion',
  'hpMistranslation', 'hpTypo', 'hpInconsistency', 'hpSpecQuestion', 'hpCreationStandard')
$script:RowDayBreakdownFields = @('bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount')
# The day a change of a row itself is of: today on this PC, unless a day (yyyy-MM-dd) is set
# here while values of another day are saved.
$script:RowDayDate = $null

function Get-RowDayToday {
  if ($script:RowDayDate) { return [string]$script:RowDayDate }
  return [DateTime]::Now.ToString('yyyy-MM-dd')
}

# The record of a row and a day has an ID made from the two. It is found without a search, and
# two PCs that record the same day write the same record: their saves are combined field by
# field like those of any other record.
function Get-LanguageRowDayId([string]$rowId, [string]$date) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("LanguageRowDay|$($rowId.ToLowerInvariant())|$date")) } finally { $sha.Dispose() }
  $bytes = New-Object byte[] 16
  [Array]::Copy($hash, $bytes, 16)
  return (New-Object System.Guid -ArgumentList (,$bytes)).ToString()
}

# The values of a language row that are recorded day by day, under the names the day record has
# for them, for what differs between two versions of the row. $before: nothing for a new row,
# which is compared with a row that has no values yet.
function Get-LanguageRowDayValues($before, $after) {
  $values = @{}
  if ($null -eq $before) { $before = @{ currentProgressPercent=0; currentProposedTotal=$null; manualBreakdownKnown=$false } }
  $was = { param([string]$key) if ($before.ContainsKey($key) -and $null -ne $before[$key]) { $before[$key] } else { 0 } }
  foreach ($key in $script:RowDayCountFields) {
    if (-not (Test-SameValue (& $was $key) $after[$key])) { $values[$key] = $after[$key] }
  }
  if (-not (Test-SameValue (& $was 'currentProgressPercent') $after.currentProgressPercent)) { $values['progressPercent'] = $after.currentProgressPercent }
  # The proposed count is one thing with its breakdown: the total that was typed, or the sum of
  # the six counts, which a day keeps only while the total follows them.
  $proposedChanged = (-not (Test-SameValue $before.currentProposedTotal $after.currentProposedTotal)) -or
    (($before.manualBreakdownKnown -eq $true) -ne ($after.manualBreakdownKnown -eq $true))
  foreach ($key in $script:RowDayBreakdownFields) {
    if (-not (Test-SameValue (& $was $key) $after[$key])) { $proposedChanged = $true }
  }
  if ($proposedChanged) {
    $values['proposedTotal'] = Get-LanguageRowProposed $after
    $breakdown = Get-LanguageRowBreakdown $after
    foreach ($key in $script:RowDayBreakdownFields) {
      if ($null -ne $breakdown) { $values[$key] = $breakdown[$key] } else { $values[$key] = $null }
    }
  }
  return $values
}

# For each language row, the latest day that holds its progress and the latest that holds its
# proposed count: what the row has now is what it measured last. Made once for a state from the
# day records, and kept up to date by Set-LanguageRowDay while saves go on working with the state.
function Add-RowDayLatest($latest, $record) {
  $rowId = [string]$record.languageRowId
  if (-not $latest.ContainsKey($rowId)) { $latest[$rowId] = @{ progress=''; proposed=''; days=@{} } }
  $date = [string]$record.date
  # The days a row has a record of, for looking at what days after a given one hold.
  $latest[$rowId].days[$date] = $true
  if ($null -ne $record.progressPercent -and [string]::CompareOrdinal($date, [string]$latest[$rowId].progress) -gt 0) { $latest[$rowId].progress = $date }
  if ($null -ne $record.proposedTotal -and [string]::CompareOrdinal($date, [string]$latest[$rowId].proposed) -gt 0) { $latest[$rowId].proposed = $date }
}

function Get-RowDayLatest($state) {
  if ($state.ContainsKey('rowDayLatest')) { return $state.rowDayLatest }
  $latest = @{}
  if ($state.records.LanguageRowDay) {
    foreach ($entry in $state.records.LanguageRowDay.Values) { Add-RowDayLatest $latest $entry.record }
  }
  $state.rowDayLatest = $latest
  return $latest
}

# Whether a day later than this one holds the progress, and the proposed count, of the row.
function Test-LaterRowDay($state, [string]$rowId, [string]$date) {
  $found = (Get-RowDayLatest $state)[$rowId]
  if (-not $found) { return @{ progress=$false; proposed=$false } }
  return @{ progress=([string]::CompareOrdinal([string]$found.progress, $date) -gt 0);
    proposed=([string]::CompareOrdinal([string]$found.proposed, $date) -gt 0) }
}

# The record of a row and a day, or nothing.
function Get-LanguageRowDayRecord($state, [string]$rowId, [string]$date) {
  if (-not $state.records.LanguageRowDay) { return $null }
  $entry = $state.records.LanguageRowDay[(Get-LanguageRowDayId $rowId $date)]
  if ($entry) { return $entry.record }
  return $null
}

# Which of these counts of a row a day later than this one holds ($fields: names the day
# record has for them). Looked at day by day, and only the days after: a file of another tool
# is nearly always of the newest day, and then there is nothing to look at.
function Get-RowDayLaterFields($state, [string]$rowId, [string]$date, $fields) {
  $later = @{}
  $wanted = @($fields)
  $found = (Get-RowDayLatest $state)[$rowId]
  if (-not $found -or $wanted.Count -eq 0) { return $later }
  foreach ($day in @($found.days.Keys)) {
    if ([string]::CompareOrdinal([string]$day, $date) -le 0) { continue }
    $record = Get-LanguageRowDayRecord $state $rowId ([string]$day)
    if (-not $record) { continue }
    foreach ($key in $wanted) { if ($null -ne $record[[string]$key]) { $later[[string]$key] = $true } }
  }
  return $later
}

# Whether the day of a row would change if these values were recorded for it.
function Test-LanguageRowDayDiffers($state, [string]$rowId, [string]$date, $values) {
  $record = Get-LanguageRowDayRecord $state $rowId $date
  if (-not $record) { return ($values.Count -gt 0) }
  foreach ($key in @($values.Keys)) { if (-not (Test-SameValue $record[[string]$key] $values[$key])) { return $true } }
  return $false
}

# Records values for a day of a row without touching the row: what a file says a row measured
# on a day, when a later day already holds those values and the row therefore keeps what it has
# now (Schema v2 constraint language-row-day). The row must be there.
function Set-LanguageRowDayValues([string]$rowId, [string]$date, $values, [string]$actorMemberId) {
  $state = Get-StoreState
  $rowEntry = $null
  if ($state.records.LanguageRow) { $rowEntry = $state.records.LanguageRow[$rowId] }
  if (-not $rowEntry -or -not $rowEntry.titleId) { throw 'BAD_REQUEST:The language row was not found' }
  $operationDir = Join-Path (Get-TitleRecordsPath ([string]$rowEntry.titleId)) 'operations'
  if (-not [IO.Directory]::Exists($operationDir)) { throw 'BAD_REQUEST:Operation folder missing' }
  return (Set-LanguageRowDay $state $rowId $date $values $actorMemberId $operationDir ([DateTime]::UtcNow.ToString('o')))
}

# Records values for a row and a day. $values: field of the day record -> value. Only these are
# written; what the day holds otherwise stays. Returns the ID of the record when something was
# written, and nothing when the day already held these values.
function Set-LanguageRowDay($state, [string]$rowId, [string]$date, $values, [string]$actorMemberId, [string]$operationDir, [string]$now) {
  if (-not $values -or $values.Count -eq 0 -or -not $rowId) { return $null }
  if (-not $script:StoreSchema.entities.ContainsKey('LanguageRowDay')) { return $null }
  if ($null -eq (ConvertTo-CalendarDate $date)) { return $null }
  $id = Get-LanguageRowDayId $rowId $date
  $entry = $null
  if ($state.records.LanguageRowDay) { $entry = $state.records.LanguageRowDay[$id] }
  if ($entry) { $record = ConvertTo-Plain $entry.record }
  else {
    $record = @{}
    foreach ($definition in $script:StoreSchema.entities.LanguageRowDay.fields) { $record[[string]$definition.key] = $null }
    $record.id = $id
    $record.languageRowId = $rowId
    $record.date = $date
    $record.createdAt = $now
    $record.createdByMemberId = $actorMemberId
  }
  $changed = $false
  foreach ($key in @($values.Keys)) {
    $name = [string]$key
    if (-not $record.ContainsKey($name)) { continue }
    if (-not (Test-SameValue $record[$name] $values[$key])) { $record[$name] = $values[$key]; $changed = $true }
  }
  if (-not $changed) { return $null }
  $record.updatedAt = $now
  $record.updatedByMemberId = $actorMemberId
  $parent = ''
  $supersedes = @()
  if ($entry) {
    $parent = [string]$entry.headEventId
    if ($entry.headEventIds) { $supersedes = @($entry.headEventIds) }
  }
  Add-Operation $operationDir 'LanguageRowDay' $id $record $parent $actorMemberId -AlsoSupersedes $supersedes | Out-Null
  if ($state.ContainsKey('rowDayLatest')) { Add-RowDayLatest $state.rowDayLatest $record }
  return $id
}

# After a language row was saved: what changed of its values is recorded for today.
function Sync-LanguageRowDay($state, $before, $after, [string]$actorMemberId, [string]$operationDir, [string]$now) {
  $values = Get-LanguageRowDayValues $before $after
  if ($values.Count -eq 0) { return $null }
  return (Set-LanguageRowDay $state ([string]$after.id) (Get-RowDayToday) $values $actorMemberId $operationDir $now)
}

# After a daily record that carries the values of its day was saved: they are recorded for its work date.
function Sync-DailyWorkDay($state, $work, [string]$actorMemberId, [string]$operationDir, [string]$now) {
  if (-not (Test-DailyWorkCarriesValues $work)) { return $null }
  $values = @{ progressPercent=$work.progressAtWorkDate; proposedTotal=$work.proposedTotalAtWorkDate }
  $kept = Get-DailyWorkBreakdown $work
  foreach ($key in $script:RowDayBreakdownFields) {
    if ($null -ne $kept) { $values[$key] = $kept[$key] } else { $values[$key] = $null }
  }
  return (Set-LanguageRowDay $state ([string]$work.languageRowId) ([string]$work.workDate) $values $actorMemberId $operationDir $now)
}
