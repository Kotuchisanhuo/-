# Handing files over to and from other tools (Schema v2 constraint data-exchange). In the data
# folder, "_Import" holds what other tools put there for this app to read: one folder, for the
# file of each day - what the language rows measured that day, and what each member did on them.
# "_Export/structure.json" is written by this app for other tools to read: the titles with their
# versions, tasks and language rows as they are now, each with its ID and the path of its folder.
# The file is worked out from the records; it is not data of the schema and is never read back.

$script:ExchangeImportName = '_Import'
$script:ExchangeExportName = '_Export'
# The name of the folder under "_Import", as the screen names the page of the daily report (this
# file is kept to ASCII, so it is spelled by its code points). Until 2026-11-20 there were two
# more, for the counts of BUG and for the other values of the rows: they are no longer read,
# and are taken away where they are empty.
$script:ExchangeDailyName = -join [char[]]@(0x65E5, 0x5831)
$script:ExchangeRetiredNames = @('BUG', (-join [char[]]@(0x7DCF, 0x89A7)))
$script:ExchangeFileName = 'structure.json'
# The file is written again after a change, at most once in this many seconds while changes follow
# one another (making many rows in one go writes it once or twice, not once for each row).
$script:ExchangeSeconds = 5
$script:ExchangeDue = $false
# Since when the file is due.
$script:ExchangeDueClock = [Diagnostics.Stopwatch]::StartNew()
$script:ExchangeWrittenAt = [DateTime]::MinValue

function Get-ExchangePaths {
  $import = [IO.Path]::Combine($script:StoreRoot, $script:ExchangeImportName)
  $export = [IO.Path]::Combine($script:StoreRoot, $script:ExchangeExportName)
  return @{ import=$import; daily=[IO.Path]::Combine($import, $script:ExchangeDailyName); export=$export;
    structure=[IO.Path]::Combine($export, $script:ExchangeFileName) }
}

# Called when a data folder is opened: the folders are made, and the file is written for the first time.
function Initialize-Exchange {
  $paths = Get-ExchangePaths
  foreach ($folder in @($paths.daily, $paths.export)) { [IO.Directory]::CreateDirectory($folder) | Out-Null }
  # The folders that are no longer read go when nothing is in them; one that still holds files
  # of another tool is left as it is (a folder that is not empty is not deleted).
  foreach ($name in $script:ExchangeRetiredNames) {
    $old = [IO.Path]::Combine([string]$paths.import, [string]$name)
    try { if ([IO.Directory]::Exists($old)) { [IO.Directory]::Delete($old) } } catch { }
  }
  $script:ExchangeDue = $true
  $script:ExchangeDueClock.Restart()
  $script:ExchangeWrittenAt = [DateTime]::MinValue
  # The server leaves the file for the first moment nobody asks for anything (ExchangeAtOpen):
  # writing it means reading the folders of every row, and the app would not answer until then.
  if ($script:ExchangeAtOpen) { Update-StructureExport }
}
$script:ExchangeAtOpen = $true

function ConvertTo-ExchangeText($value) {
  if ($null -eq $value) { return $null }
  $text = [string]$value
  if (-not $text) { return $null }
  return $text
}

# The planned dates of a task, as the overview shows them (Schema v2 constraint task-dates): the
# first start and the last due date of its language rows that are in use, or the dates of the
# task itself while none of those rows has a planned date.
function Get-TaskDates($task, $rows) {
  $used = @($rows | Where-Object { $_ -and -not $_.archivedAt })
  $starts = @($used | ForEach-Object { [string]$_.startDate } | Where-Object { $_ } | Sort-Object)
  $dues = @($used | ForEach-Object { [string]$_.dueDate } | Where-Object { $_ } | Sort-Object)
  if (-not $starts.Count -and -not $dues.Count) { return @{ startDate=$task.startDate; dueDate=$task.dueDate } }
  return @{ startDate=$(if ($starts.Count) { $starts[0] } else { $null }); dueDate=$(if ($dues.Count) { $dues[-1] } else { $null }) }
}

# What the file says: every title that was not deleted, with what is below it, in the order of the overview.
function Get-StructureExport($state) {
  # Where the folders are is taken from what was read of them before, while that is kept
  # (lib/workfolders.ps1): the file is written again and again, the folders seldom change.
  Reset-WorkFolderScans 'kept'
  $children = @{}
  foreach ($entity in @('Version', 'Task', 'LanguageRow')) {
    $parentKey = [string]$script:StoreHierarchy[$entity].parentKey
    if (-not $state.records[$entity]) { continue }
    foreach ($entry in $state.records[$entity].Values) {
      $key = "$entity|$([string]$entry.record[$parentKey])"
      if (-not $children.ContainsKey($key)) { $children[$key] = New-Object System.Collections.ArrayList }
      [void]$children[$key].Add($entry)
    }
  }
  $ordered = { param($entries) @($entries | Sort-Object @{ Expression={ [double]$(if ($null -ne $_.record.sortOrder) { $_.record.sortOrder } else { 0 }) } },
    @{ Expression={ [string]$_.record.createdAt } }) }
  $memberName = { param($id)
    if (-not $id -or -not $state.records.Member -or -not $state.records.Member[[string]$id]) { return $null }
    return ConvertTo-ExchangeText $state.records.Member[[string]$id].record.displayName }
  $folderOf = { param($entity, $id)
    try {
      $found = Resolve-WorkFolder $state $entity ([string]$id)
      if ($found.state -eq 'ok') { return [string]$found.path }
    } catch { }
    return $null }
  $titles = @()
  $titleEntries = @()
  if ($state.records.Title) { $titleEntries = & $ordered @($state.records.Title.Values) }
  foreach ($title in $titleEntries) {
    $titleArchived = [bool]$title.record.archivedAt
    $versions = @()
    $versionEntries = @()
    if ($children.ContainsKey("Version|$($title.record.id)")) { $versionEntries = & $ordered @($children["Version|$($title.record.id)"]) }
    foreach ($version in $versionEntries) {
      $versionArchived = $titleArchived -or [bool]$version.record.archivedAt
      $tasks = @()
      $taskEntries = @()
      if ($children.ContainsKey("Task|$($version.record.id)")) { $taskEntries = & $ordered @($children["Task|$($version.record.id)"]) }
      foreach ($task in $taskEntries) {
        $taskArchived = $versionArchived -or [bool]$task.record.archivedAt
        $languages = @()
        $rowEntries = @()
        if ($children.ContainsKey("LanguageRow|$($task.record.id)")) { $rowEntries = & $ordered @($children["LanguageRow|$($task.record.id)"]) }
        foreach ($row in $rowEntries) {
          $option = if ($state.records.LanguageOption) { $state.records.LanguageOption[[string]$row.record.languageOptionId] } else { $null }
          $folder = & $folderOf 'LanguageRow' $row.record.id
          $bug = $null
          if ($folder) {
            $bug = [IO.Path]::Combine($folder, $script:WorkFolderBugName)
            if (-not (Test-WorkFolderBug $bug)) { $bug = $null }
          }
          $languages += ,([ordered]@{ id=[string]$row.record.id; name=$(if ($option) { [string]$option.record.label } else { $null });
            status=(ConvertTo-ExchangeText $row.record.status); owner=(& $memberName $row.record.ownerMemberId);
            startDate=(ConvertTo-ExchangeText $row.record.startDate); dueDate=(ConvertTo-ExchangeText $row.record.dueDate);
            archived=($taskArchived -or [bool]$row.record.archivedAt); folder=$folder; bugFolder=$bug })
        }
        $dates = Get-TaskDates $task.record @($rowEntries | ForEach-Object { $_.record })
        $tasks += ,([ordered]@{ id=[string]$task.record.id; name=[string]$task.record.name;
          status=(ConvertTo-ExchangeText $task.record.status); owner=(& $memberName $task.record.ownerMemberId);
          startDate=(ConvertTo-ExchangeText $dates.startDate); dueDate=(ConvertTo-ExchangeText $dates.dueDate);
          archived=$taskArchived; folder=(& $folderOf 'Task' $task.record.id); languages=$languages })
      }
      $versions += ,([ordered]@{ id=[string]$version.record.id; name=[string]$version.record.name;
        status=(ConvertTo-ExchangeText $version.record.status); leader=(ConvertTo-ExchangeText $version.record.contactName);
        startDate=(ConvertTo-ExchangeText $version.record.startDate); dueDate=(ConvertTo-ExchangeText $version.record.dueDate);
        noTouchDate=(ConvertTo-ExchangeText $version.record.noTouchDate); master1Date=(ConvertTo-ExchangeText $version.record.master1Date);
        master2Date=(ConvertTo-ExchangeText $version.record.master2Date); bugCloseDate=(ConvertTo-ExchangeText $version.record.bugCloseDate);
        archived=$versionArchived; folder=(& $folderOf 'Version' $version.record.id); tasks=$tasks })
    }
    $titles += ,([ordered]@{ id=[string]$title.record.id; name=[string]$title.record.name;
      confidential=([string]$title.record.visibility -eq 'confidential'); archived=$titleArchived;
      folder=(& $folderOf 'Title' $title.record.id); versions=$versions })
  }
  # The members in use, by name and by login name: the files of daily work name them this way.
  $members = @()
  if ($state.records.Member) {
    foreach ($entry in @($state.records.Member.Values | Sort-Object { [string]$_.record.displayName })) {
      if ($entry.record.active -eq $false) { continue }
      $members += ,([ordered]@{ id=[string]$entry.record.id; name=(ConvertTo-ExchangeText $entry.record.displayName);
        loginName=(ConvertTo-ExchangeText $entry.record.loginName) })
    }
  }
  $paths = Get-ExchangePaths
  # formatVersion 2 (2026-11-20): importFolders names one folder, the one of the daily files.
  return [ordered]@{ formatVersion=2; generatedAt=[DateTimeOffset]::Now.ToString('yyyy-MM-ddTHH:mm:sszzz');
    workspaceId=[string]$script:StoreManifest.workspaceId; titleFolder=(Get-WorkFolderRoot $state);
    importFolders=([ordered]@{ daily=[string]$paths.daily });
    members=$members; titles=$titles }
}

# JSON on one line, laid out with two spaces to a level, so that a person can read the file too.
function Format-ExchangeJson([string]$json) {
  $text = New-Object System.Text.StringBuilder
  $depth = 0
  $inString = $false
  for ($index = 0; $index -lt $json.Length; $index++) {
    $char = $json[$index]
    if ($inString) {
      [void]$text.Append($char)
      if ($char -eq '\') { $index++; [void]$text.Append($json[$index]) }
      elseif ($char -eq '"') { $inString = $false }
      continue
    }
    if ($char -eq '"') { $inString = $true; [void]$text.Append($char); continue }
    if ($char -eq '{' -or $char -eq '[') {
      $closing = $json[$index + 1]
      if ($closing -eq '}' -or $closing -eq ']') { [void]$text.Append($char).Append($closing); $index++; continue }
      $depth++
      [void]$text.Append($char).Append("`r`n").Append(' ' * ($depth * 2))
    } elseif ($char -eq '}' -or $char -eq ']') {
      $depth--
      [void]$text.Append("`r`n").Append(' ' * ($depth * 2)).Append($char)
    } elseif ($char -eq ',') { [void]$text.Append($char).Append("`r`n").Append(' ' * ($depth * 2)) }
    elseif ($char -eq ':') { [void]$text.Append(': ') }
    else { [void]$text.Append($char) }
  }
  return $text.ToString() + "`r`n"
}

# Writes the file. It is written under another name first and then put in place, so a tool that
# reads it at that moment gets the file as it was or as it is, never half of it.
function Write-StructureExport {
  $paths = Get-ExchangePaths
  [IO.Directory]::CreateDirectory([string]$paths.export) | Out-Null
  $json = Format-ExchangeJson (ConvertTo-Json -InputObject (Get-StructureExport (Get-StoreState)) -Depth 12 -Compress)
  $temporary = [string]$paths.structure + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
  [IO.File]::WriteAllText($temporary, $json, (New-Object System.Text.UTF8Encoding($false)))
  try {
    # No backup copy is kept ([NullString]: a plain null would be passed on as an empty path).
    if ([IO.File]::Exists([string]$paths.structure)) { [IO.File]::Replace($temporary, [string]$paths.structure, [NullString]::Value) }
    else { [IO.File]::Move($temporary, [string]$paths.structure) }
  } finally {
    if ([IO.File]::Exists($temporary)) { try { [IO.File]::Delete($temporary) } catch { } }
  }
}

# ---- reading what other tools put into the folder ---------------------------------------------------
# The files follow the template of this app (docs/exchange-format.md), so they are read as they
# are. One file is one day:
#   _Import/<daily>/*.json   { date, rows: [ { id, progress, counts: { bugS, ... },
#                                              work: [ { loginName, member, hours, completedToday, ... } ] } ] }
# date: the day the file is of. A row is a language row, by its id. progress and counts are what
# the row measured by the end of that day; work is what each member did on the row that day.
# A file gives base values only: what the app works out itself (totals, hours worked, amounts)
# is never taken from a file, and neither is what is planned (states, dates, people in charge):
# that is kept in the app.
# (Until 2026-11-20 there were three kinds of files in three folders. A file of daily work in
# the shape of that time - { entries: [ { languageRowId, date, ... } ] } - is still read. The
# folder "BUG" inside the work folder of a language row is a place for people to keep material.)
$script:ExchangeFileBytes = 2MB
$script:ExchangeFilesPerRun = 50
# The parts of the proposed total: when a file gives any of them, the total follows the parts.
$script:ExchangeBreakdownFields = @('bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount')
# What the app works out and a file therefore cannot set.
$script:ExchangeDerivedFields = @('currentProposedTotal', 'manualBreakdownKnown')

function Get-ExchangeHash([string]$text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
}

# A file of another tool: its text and what it says, or the reason it cannot be read.
function Read-ExchangeFile([string]$path) {
  $found = @{ path=$path; name=[IO.Path]::GetFileName($path); text=''; data=$null; failure='' }
  try {
    if (([IO.FileInfo]$path).Length -gt $script:ExchangeFileBytes) { $found.failure = 'The file is larger than 2 MB'; return $found }
    $found.text = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
    $found.data = ConvertTo-Plain (ConvertFrom-Json -InputObject $found.text)
    if ($found.data -isnot [System.Collections.IDictionary]) { $found.failure = 'The file is not a JSON object'; $found.data = $null }
  } catch { $found.failure = 'The file could not be read as JSON' }
  return $found
}

# What a daily file says, as the lines an import takes: the values of the rows, for the day the
# file is of, and the work of the members. Or the reason the file cannot be taken at all.
# The values of a row and each record of work are taken or refused by themselves. A count the
# app works out, or anything that is not a count, makes the values of that row a problem: it is
# given a key no import knows.
function ConvertTo-ExchangeImport($data, $allowed) {
  $found = @{ failure=''; rows=@(); work=@() }
  if ($data.Contains('rows')) {
    $date = [string](ConvertTo-ImportDate $data.date)
    if (-not $date) { $found.failure = 'The file does not say which day it is of (date: yyyy-MM-dd)'; return $found }
    if ([string]::CompareOrdinal($date, [DateTime]::Now.ToString('yyyy-MM-dd')) -gt 0) { $found.failure = 'The day of the file is in the future'; return $found }
    $line = 0
    foreach ($given in @($data.rows)) {
      if ($null -eq $given) { continue }
      $line++
      if ($given -isnot [System.Collections.IDictionary]) { $found.rows += ,@{ line=$line; rowId=''; entity='LanguageRow'; values=@{}; date=$date }; continue }
      $id = [string]$given.id
      $values = @{}
      $clear = @()
      $refused = $false
      $parts = 0
      foreach ($key in @($given.Keys)) {
        $name = [string]$key
        if ($name -in @('id', 'name', 'work')) { continue }
        if ($name -eq 'progress') { $values['LanguageRow.currentProgressPercent'] = $given[$key]; continue }
        if ($name -eq 'counts' -and $given[$key] -is [System.Collections.IDictionary]) {
          foreach ($countKey in @($given[$key].Keys)) {
            $field = [string]$countKey
            $count = $given[$key][$countKey]
            if ($null -eq $count -or "$count" -eq '') { continue }
            $target = $allowed["LanguageRow.$field"]
            if (-not $target -or $field -in $script:ExchangeDerivedFields -or -not ([string]$target.type).StartsWith('Count')) {
              $values["LanguageRow.$field (not taken)"] = $count
              $refused = $true
              continue
            }
            $values["LanguageRow.$field"] = $count
            if ($field -in $script:ExchangeBreakdownFields) { $parts++; $clear = @('currentProposedTotal') }
          }
          continue
        }
        if ($null -eq $given[$key] -or "$($given[$key])" -eq '') { continue }
        $values["LanguageRow.$name (not taken)"] = $given[$key]
        $refused = $true
      }
      # The breakdown of the proposed count is given whole or not at all (the import says so).
      if ($parts -gt 0 -and $parts -lt $script:ExchangeBreakdownFields.Count) { $refused = $true }
      if ($values.Count -gt 0) { $found.rows += ,@{ line=$line; rowId=$id; entity='LanguageRow'; values=$values; clearFields=$clear; date=$date } }
      if ($null -eq $given.work) { continue }
      foreach ($done in @($given.work)) {
        $item = @{ line=$line; languageRowId=$id; date=$date }
        if ($done -is [System.Collections.IDictionary]) {
          foreach ($key in @('member', 'loginName', 'hours', 'minutes', 'completedToday', 'blockers', 'tomorrowPlan')) {
            if ($done.Contains($key)) { $item[$key] = $done[$key] }
          }
          # The progress of the row that day is kept with the record of each member too, as a
          # record typed in the app keeps it - unless the values of the row are refused.
          if (-not $refused -and $null -ne $given.progress -and "$($given.progress)" -ne '') { $item['progress'] = $given.progress }
        }
        $found.work += ,$item
      }
    }
    if (($found.rows.Count + $found.work.Count) -eq 0) { $found.failure = 'The file names no rows' }
    return $found
  }
  # The shape of before 2026-11-20: records of work, each with its own row and date.
  $line = 0
  foreach ($given in @($data.entries)) {
    if ($null -eq $given) { continue }
    $line++
    if ($given -isnot [System.Collections.IDictionary]) { $found.work += ,@{ line=$line }; continue }
    $item = @{ line=$line }
    foreach ($key in @('languageRowId', 'member', 'loginName', 'date', 'hours', 'minutes', 'completedToday', 'blockers', 'tomorrowPlan', 'progress')) {
      if ($given.Contains($key)) { $item[$key] = $given[$key] }
    }
    $found.work += ,$item
  }
  if ($found.work.Count -eq 0) { $found.failure = 'The file names no rows' }
  return $found
}

# Under whose name the files are read: the administrator who has been one longest (imports are
# an administrator's, constraint data-import), or, while there is none, the member who opened the app.
function Get-ExchangeActor($state, [string]$openedBy) {
  $found = $null
  foreach ($entry in @($state.records.Member.Values)) {
    if ($entry.record.active -eq $false -or -not (Test-MemberAdmin $state ([string]$entry.record.id))) { continue }
    if (-not $found -or (ConvertTo-InstantText $entry.record.createdAt) -lt (ConvertTo-InstantText $found.record.createdAt)) { $found = $entry }
  }
  if ($found) { return [string]$found.record.id }
  return $openedBy
}

# POST /api/exchange/import: reads what is new in the folders and saves it. Any member in use
# may ask for it (the screen does when the app is opened): what is saved is what the files say,
# not what the member chose, and it is recorded as imports of an administrator. A file is taken
# once: it is known by its content, so a file written again with the same content is not read twice.
$script:ExchangeReading = $false
function Invoke-ExchangeImport($payload) {
  $payload = ConvertTo-Plain $payload
  $openedBy = [string]$payload.memberId
  $state = Get-StoreState
  if (-not $openedBy -or -not $state.records.Member -or -not $state.records.Member[$openedBy] -or
      $state.records.Member[$openedBy].record.active -eq $false) { throw 'BAD_REQUEST:An existing memberId is required' }
  $memberId = Get-ExchangeActor $state $openedBy
  $script:ExchangeReading = $true
  try { return (Read-ExchangeFolders $state $memberId) } finally { $script:ExchangeReading = $false }
}

function Read-ExchangeFolders($state, [string]$memberId) {
  $paths = Get-ExchangePaths
  $allowed = @{}
  foreach ($target in (Get-ImportTargets).targets) { $allowed[$target.key] = $target }
  $taken = @{}
  if ($state.records.ImportRun) { foreach ($entry in $state.records.ImportRun.Values) { if ($entry.record.fileHash) { $taken[[string]$entry.record.fileHash] = $true } } }
  $summary = @{ files=0; changed=0; problems=0; runs=@() }
  $record = { param($answer, [string]$name)
    $counts = $answer.result.counts
    $changed = [int]$answer.result.work.created + [int]$answer.result.work.updated
    foreach ($count in @($counts.Values)) { $changed += [int]$count.created + [int]$count.updated }
    $summary.files++
    $summary.changed += $changed
    $summary.problems += [int]$answer.result.problemCount
    $summary.runs += ,@{ fileName=$name; changed=$changed; problems=[int]$answer.result.problemCount; failure=[string]$answer.result.failure } }

  $folder = [string]$paths.daily
  if (-not [IO.Directory]::Exists($folder)) { return $summary }
  # The files that were not read yet. A file is known by its content: one that was read is not
  # read again, and two files that say the same are read once.
  $waiting = @()
  foreach ($info in @(([IO.DirectoryInfo]$folder).GetFiles('*.json') | Sort-Object Name)) {
    $read = Read-ExchangeFile $info.FullName
    $hash = Get-ExchangeHash "daily:$($read.text)$($read.failure)"
    if ($taken.ContainsKey($hash)) { continue }
    $taken[$hash] = $true
    $day = ''
    if ($read.data) { $day = [string](ConvertTo-ImportDate $read.data.date) }
    $waiting += ,@{ read=$read; hash=$hash; name=[string]$info.Name; day=$day }
  }
  # The earliest day first, whatever the files are called: what a row has now is what its
  # latest day says. Each file is an import of its own; within one, the values of the rows come
  # before the work (a record of work takes the count its row has by then).
  foreach ($file in @($waiting | Sort-Object @{ Expression={ [string]$_.day } }, @{ Expression={ [string]$_.name } })) {
    if ($summary.files -ge $script:ExchangeFilesPerRun) { break }
    $name = "$([IO.Path]::GetFileName($folder))/$($file.name)"
    $request = @{ memberId=$memberId; fileName=$name; fileHash=$file.hash }
    if ($file.read.failure) { $request.failure = $file.read.failure }
    else {
      $lines = ConvertTo-ExchangeImport $file.read.data $allowed
      if ($lines.failure) { $request.failure = $lines.failure }
      # A file too long for one import is put on record as one that was not read, so that it
      # does not stop the files after it every time the folder is looked at.
      elseif (($lines.rows.Count + $lines.work.Count) -gt $script:ImportRowLimit) { $request.failure = 'The file holds more than 5000 rows' }
      else {
        if ($lines.rows.Count -gt 0) { $request.rows = $lines.rows }
        if ($lines.work.Count -gt 0) { $request.work = $lines.work }
      }
    }
    $answer = Invoke-DataImport $request
    & $record $answer $name
  }
  return $summary
}

# Said after something changed that the file shows.
function Set-StructureExportDue {
  if (-not $script:ExchangeDue) { $script:ExchangeDue = $true; $script:ExchangeDueClock.Restart() }
}
# For how many seconds the file has been due; 0 when it is not.
function Get-StructureExportWait {
  if ($script:ExchangeDue) { return [double]$script:ExchangeDueClock.Elapsed.TotalSeconds }
  return [double]0
}

# Writes the file when it is due and was not written in the last few seconds. Never fails
# what it is called after; a file that could not be written stays due.
function Update-StructureExport([switch]$Now) {
  if (-not $script:ExchangeDue) { return }
  if (-not $Now -and ([DateTime]::UtcNow - $script:ExchangeWrittenAt).TotalSeconds -lt $script:ExchangeSeconds) { return }
  try {
    Write-StructureExport
    $script:ExchangeDue = $false
    $script:ExchangeWrittenAt = [DateTime]::UtcNow
  } catch { }
}
