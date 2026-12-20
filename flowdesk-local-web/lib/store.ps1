$script:StoreUtf8 = New-Object System.Text.UTF8Encoding($false)
# Fields of a language row that are no longer used. Operation files written before still hold
# them; they are left out when a row is read and passed over when one is saved. bugSourceFolders
# (the folders whose Excel files were counted as BUG) went on 2026-11-18 with that way of counting.
$script:StoreRetiredLanguageFields = @('safeThreshold', 'bugSMinus', 'progressTarget', 'bugSourceFolders')
# Per-member view and edit settings of a title were replaced by Title.visibility and the member
# permissions. Operation files written before that still hold them; they are no longer read.
# ImportSource (the saved ways of reading a file, and the folders checked with them) went on 2026-11-20.
$script:StoreRetiredEntities = @('TitleAccess', 'ImportSource')
# Every save rewrites these, so they never count as an edit when two versions are compared.
$script:StoreBookkeepingFields = @('updatedAt', 'updatedByMemberId')
# Worked out again from the other fields whenever two versions are combined.
$script:StoreDerivedFields = @{ LanguageRow=@('manualBreakdownKnown') }
# The rows of the overview: what each one holds below it, and the field that names its parent.
$script:StoreHierarchy = @{
  Title=@{ child='Version'; parent=$null; parentKey=$null }
  Version=@{ child='Task'; parent='Title'; parentKey='titleId' }
  Task=@{ child='LanguageRow'; parent='Version'; parentKey='versionId' }
  LanguageRow=@{ child=$null; parent='Task'; parentKey='taskId' }
}
. (Join-Path $PSScriptRoot 'budget.ps1')
. (Join-Path $PSScriptRoot 'activity.ps1')
. (Join-Path $PSScriptRoot 'reports.ps1')
. (Join-Path $PSScriptRoot 'accounts.ps1')
. (Join-Path $PSScriptRoot 'import.ps1')
. (Join-Path $PSScriptRoot 'workfolders.ps1')
. (Join-Path $PSScriptRoot 'exchange.ps1')
. (Join-Path $PSScriptRoot 'rowdays.ps1')
. (Join-Path $PSScriptRoot 'cache.ps1')
# Operation files are append-only, so each one is parsed once and then kept in memory.
# An entry is reused only while the file keeps the same size and modified time; both
# arrive with the folder listing, so checking them costs no extra file access.
$script:StoreOperationCache = @{}
$script:StoreTitleFolderCache = @{}
$script:StoreStateMemo = $null
# The state put together last, and the operation files it was put together from: for each path
# one number made of the size and the time the file was written (Get-StoreState).
$script:StoreStateKept = $null
$script:StoreStateFiles = $null
# Listing the operation files is what every reading of the state costs, and on a network share
# it is the slow part. While a request that only reads is answered (StoreStateQuick, set by the
# server), the state of the last listing is handed out again for this many milliseconds; 0 means
# the files are listed every time. Anything this process writes makes the state stale at once,
# so its own saves are never missed; what another PC saved is seen that much later at most.
$script:StoreStateListEvery = 0
$script:StoreStateQuick = $false
$script:StoreStateStale = $true
# Where requests are told apart (the server sets StoreStateRequest, and clears StoreStateListed
# when a request comes in), the files are listed once for a request: what a save reads before it
# writes and what is read after it are that one state plus what the save itself wrote
# (Add-OwnOperationFile). Without this a save listed the folders three or four times over.
$script:StoreStateRequest = $false
$script:StoreStateListed = $false
$script:StoreStateClock = [Diagnostics.Stopwatch]::StartNew()
# When this many files or more are to be read at once (a data folder is opened), they are read
# several at a time: on a network share opening a small file takes milliseconds, and thousands
# of them one after another take half a minute (measured 2026-11-20: 6000 files 32 s in a row,
# 4 s with 8 at a time).
$script:StoreReadLanes = 8
$script:StoreReadLanesFrom = 64

function ConvertTo-Plain($value) {
  if ($null -eq $value) { return $null }
  # A text or a number is what it is (also when PowerShell hands it over wrapped).
  if ($value -is [string] -or $value -is [ValueType]) { return $value }
  if ($value -is [System.Collections.IDictionary]) {
    $result = @{}
    foreach ($key in $value.Keys) { $result[[string]$key] = ConvertTo-Plain $value[$key] }
    return $result
  }
  if ($value -is [pscustomobject]) {
    $result = @{}
    foreach ($property in $value.PSObject.Properties) { $result[$property.Name] = ConvertTo-Plain $property.Value }
    return $result
  }
  if ($value -is [array]) {
    $result = @()
    foreach ($item in $value) { $result += ,(ConvertTo-Plain $item) }
    return ,$result
  }
  return $value
}

# ConvertFrom-StoreJson (a JSON text as the tables and lists the app works with) is in
# lib/cache.ps1, which is loaded above: the reader that runs aside while the server starts
# uses it too, and loads that file alone.

function Read-JsonFile([string]$path) {
  return ConvertFrom-StoreJson ([IO.File]::ReadAllText($path, $script:StoreUtf8))
}
function Write-NewJsonFile([string]$path, $value) {
  $bytes = $script:StoreUtf8.GetBytes((ConvertTo-Json -InputObject $value -Depth 100 -Compress))
  $stream = New-Object System.IO.FileStream($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
}

# An operation file this process wrote is put into the state it keeps, so that the next reading
# of the state need not list the folders to find it: its own saves are never missed, and on a
# network share listing is the slow part. operation: the file as it was read back after writing.
# Where there is no state to add to, or anything goes wrong, the next reading lists the files.
function Add-OwnOperationFile([string]$path, $operation, [string]$text = '') {
  if ($script:StoreStateStale -or $null -eq $script:StoreStateKept -or $null -eq $script:StoreStateFiles) {
    $script:StoreStateStale = $true
    return
  }
  try {
    # The path as a listing gives it, and the size and the time a listing will give for it.
    $file = New-Object System.IO.FileInfo $path
    if (-not $file.Exists) { throw 'The operation file is not there' }
    $full = [string]$file.FullName
    $titleId = $null
    $parent = $file.Directory.Parent
    if ($parent.Name -ne 'shared') { $titleId = $parent.Name }
    $item = @{ stamp="$($file.Length)|$($file.LastWriteTimeUtc.Ticks)"; operation=$operation; path=$full; titleId=$titleId }
    # This PC keeps what it wrote too, so the next start does not read it from the data folder.
    Add-StoreCachePending $full ([string]$item.stamp) $text
    $state = Add-StateOperations $script:StoreStateKept @(,$item)
    $script:StoreOperationCache[$full] = $item
    $script:StoreStateFiles[$full] = [long]($file.LastWriteTimeUtc.Ticks + $file.Length)
    # Until a listing has named the file: a share may give another time for it there than here.
    $script:StoreStateOwn[$full] = $true
    $script:StoreStateKept = $state
  } catch { $script:StoreStateStale = $true }
}
# The files this process wrote that no listing has named yet (Add-OwnOperationFile).
$script:StoreStateOwn = @{}

# ---- what this PC keeps of the operation files (lib/cache.ps1, constraint local-cache) ----------
# StoreCacheRoot: where it is kept. Nothing is kept while this is empty: the libraries, the
# tests, a copy of the app that is told its data folder. The server sets it.
$script:StoreCacheRoot = ''
# The folder of the data folder that is open.
$script:StoreCacheFolder = ''
# The stamp of each file that is kept on this PC, by its name there; nothing until it was looked at.
$script:StoreCacheKnown = $null
# The operations that were kept, by name, until the files of the data folder were read for the first time.
$script:StoreCacheLoaded = $null
# What was read from the data folder and is not kept yet: name -> @{ stamp; text }.
$script:StoreCachePending = @{}
# What the server read ahead while it was starting (lib/local.ps1), taken over once.
$script:StoreAhead = $null
# How many files the last reading took from the data folder, and what the last reading of
# everything was like (files, fromFolder, seconds), until someone has said it.
$script:StoreReadFromFolder = 0
$script:StoreReadNote = $null

# What was read ahead for the data folder that is open: the texts of the files that had to be
# read from it, and what this PC had kept. Nothing when nothing was read ahead, or for another folder.
function Get-StoreAhead {
  if ($script:StoreReadAhead) {
    $found = $null
    try { $found = Complete-StoreReadAhead } catch { $found = $null }
    $script:StoreAhead = $null
    if ($found -is [System.Collections.IDictionary] -and
        [string]::Equals(([string]$found.root).TrimEnd('\'), ([string]$script:StoreRoot).TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
      $script:StoreAhead = $found
    }
  }
  return $script:StoreAhead
}

# Reads what this PC keeps, once for a data folder that is opened. Whatever goes wrong with it,
# nothing is taken from it and the files are read from the data folder.
function Open-StoreCache {
  if (-not $script:StoreCacheFolder -or $null -ne $script:StoreCacheKnown) { return }
  $script:StoreCacheKnown = @{}
  $script:StoreCacheLoaded = @{}
  try {
    $ahead = Get-StoreAhead
    # Where the state began with the picture, the segments it was made from are left aside.
    $segments = if ($ahead -and $null -ne $ahead.cache) { $ahead.cache } else { Read-CacheSegments $script:StoreCacheFolder $script:StorePictureSegments }
    foreach ($segment in @($segments)) {
      # Read ahead, a segment comes with its records already (lib/local.ps1).
      $operations = $segment.operations
      if ($operations -isnot [System.Collections.IDictionary]) {
        try { $operations = ConvertFrom-StoreJson ([string]$segment.body) } catch { $operations = $null }
      }
      if ($operations -isnot [System.Collections.IDictionary]) { continue }
      foreach ($name in @($segment.index.Keys)) {
        if (-not $operations.ContainsKey($name)) { continue }
        $script:StoreCacheKnown[[string]$name] = [string]$segment.index[$name]
        $script:StoreCacheLoaded[[string]$name] = $operations[$name]
      }
    }
  } catch { }
}

# A file that was read from the data folder (or written to it) is to be kept on this PC.
function Add-StoreCachePending([string]$path, [string]$stamp, [string]$text) {
  if (-not $script:StoreCacheFolder -or -not $text) { return }
  $name = Get-CacheKey $script:StoreRoot $path
  if (-not $name) { return }
  if ($null -ne $script:StoreCacheKnown -and $script:StoreCacheKnown[$name] -eq $stamp) { return }
  $script:StoreCachePending[$name] = @{ stamp=$stamp; text=$text }
}

# Keeps on this PC what is waiting to be kept: a part of it each time, so that nobody waits for
# it (the server calls this between requests). Says whether more is waiting. A PC that cannot
# keep anything (no room, no protection for this user) goes on without, for this run.
function Save-StoreCache([int]$chars = 2MB) {
  if (-not $script:StoreCacheFolder -or $script:StoreCachePending.Count -eq 0) { return $false }
  try {
    $part = @{}
    $size = 0
    foreach ($name in @($script:StoreCachePending.Keys)) {
      $part[$name] = $script:StoreCachePending[$name]
      $size += ([string]$part[$name].text).Length
      if ($size -ge $chars) { break }
    }
    $written = Write-CacheSegments $script:StoreCacheFolder $part
    if ($null -eq $script:StoreCacheKnown) { $script:StoreCacheKnown = @{} }
    foreach ($name in @($written)) {
      $script:StoreCacheKnown[[string]$name] = [string]$part[$name].stamp
      $script:StoreCachePending.Remove($name)
    }
    # Segments that were put together are new ones the picture does not know: it is made again.
    if ($script:StoreCachePending.Count -eq 0 -and (Merge-CacheSegments $script:StoreCacheFolder) -gt 0) { $script:StorePictureDue = $true }
  } catch {
    $script:StoreCachePending = @{}
    $script:StoreCacheFolder = ''
    return $false
  }
  return ($script:StoreCachePending.Count -gt 0)
}

# ---- the records as they are now first, the earlier versions afterwards --------------------------
# (constraint local-cache; 2026-12-16.) Where this PC keeps a picture (lib/cache.ps1), the first
# state of a data folder is the picture plus the files that came since: the same records as from
# all the files, in a fraction of the time. What is not there yet are the earlier versions of the
# records: such a state is "partial". Its history holds of each record the version that holds now
# and what came after it; "late" names the records that got a version since the picture.
# The earlier versions are read aside by a PowerShell of its own and put in when they are there.
# Who needs them before that waits for them (Complete-StateHistory): a save made from a version
# the state does not hold, the comparison of a report with an earlier day, an import that looks
# who made a record. The bell does not wait, it asks again (lib/activity.ps1).

# Whether the picture was looked for already in the data folder that is open.
$script:StorePictureLooked = $false
# The segments the picture was made from, and how many operation files it holds (0: there is none).
$script:StorePictureSegments = @()
$script:StorePictureFiles = 0
# Whether it has to be made again whatever it holds, since when the last one was made in this
# run, and the PowerShell that is making one.
$script:StorePictureDue = $false
$script:StorePictureClock = $null
$script:StorePictureRun = $null
# From how many files on that it does not hold it is made again, and how often that is done at most.
$script:StorePictureGrowth = 100
$script:StorePictureEveryMinutes = 10
# The earlier versions: the files they are to be read from, the PowerShell that reads them, and
# the versions of each record once they are here.
$script:StoreHistoryFiles = $null
$script:StoreHistoryRun = $null
$script:StoreHistoryFull = $null
$script:StoreHistoryFailed = $false
$script:StoreHistoryTidy = $false
# Set by the server: the earlier versions are read between requests (Step-StoreAside), so
# whoever can do without them for now is not made to wait.
$script:StoreHistoryAside = $false
# What is to be said about the reading of the earlier versions, until someone has said it.
$script:StoreHistoryNote = $null

# Forgets the picture and the earlier versions that were on their way: another data folder is
# opened, or the picture does not hold (a file is gone or is another one).
function Reset-StorePicture {
  if ($script:StoreHistoryRun) { try { [void]$script:StoreHistoryRun.shell.BeginStop($null, $null) } catch { } }
  $script:StoreHistoryRun = $null
  $script:StoreHistoryFiles = $null
  $script:StoreHistoryFull = $null
  $script:StoreHistoryFailed = $false
  $script:StorePictureSegments = @()
  $script:StorePictureFiles = 0
}

# Begins the state with the picture, where there is one. What was read ahead while the server
# started holds it already, with the list of the files and those that came since; that list is
# handed back when the caller only reads and the list is no more than some seconds old.
function Open-StorePicture {
  if ($script:StorePictureLooked -or -not $script:StoreCacheFolder) { return $null }
  $script:StorePictureLooked = $true
  $listed = $null
  $picture = $null
  try {
    $ahead = Get-StoreAhead
    if ($ahead -and $null -ne $ahead.cache) {
      $picture = $ahead.picture
      if ($picture -and $script:StoreStateQuick -and $ahead.listed -and $ahead.listedClock.Elapsed.TotalSeconds -lt 5) { $listed = $ahead.listed }
    } else { $picture = Read-CachePicture $script:StoreCacheFolder }
  } catch { $picture = $null }
  if (-not $picture) { return $null }
  $state = @{ records=$picture.records; conflicts=@(); history=$picture.history; deleted=$picture.deleted;
    partial=$true; late=(New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)) }
  # The records with several newest versions are put together as always.
  if ($picture.several.Count -gt 0) { $state.conflicts = @((Update-StateEntries $state $picture.several $false).ToArray()) }
  $script:StorePictureSegments = $picture.segments
  $script:StorePictureFiles = $picture.files.Count
  $script:StoreStateKept = $state
  $script:StoreStateFiles = $picture.files
  $script:StoreStateOwn = @{}
  return $listed
}

# Whether these operations can be taken into a partial state as it is: each version of a record
# the state knows was made from versions the state holds. One made from an earlier version (two
# people saved at the same time, or a file came late) needs the earlier versions to be judged.
function Test-OperationsFit($state, $items) {
  $here = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($item in $items) { foreach ($change in @($item.operation.changes)) { [void]$here.Add("$($change.entity)|$($change.recordId)|$($item.operation.operationId)") } }
  foreach ($item in $items) {
    foreach ($change in @($item.operation.changes)) {
      $key = "$($change.entity)|$($change.recordId)"
      if (-not $state.history.ContainsKey($key)) { continue }
      $versions = $state.history[$key]
      $known = $false
      foreach ($version in $versions) { if ([string]$version.eventId -eq [string]$item.operation.operationId) { $known = $true; break } }
      if ($known) { continue }
      $parents = @($change.baseEventIds)
      if ($parents.Count -eq 0) { return $false }
      foreach ($parentId in $parents) {
        if (-not $parentId) { return $false }
        $found = $here.Contains("$key|$parentId")
        if (-not $found) { foreach ($version in $versions) { if ([string]$version.eventId -eq [string]$parentId) { $found = $true; break } } }
        if (-not $found) { return $false }
      }
    }
  }
  return $true
}

# Reads all versions of the records from these files (those of $files that $known names): what
# is kept on this PC, the rest from the data folder. It runs in a PowerShell of its own, which
# has loaded this library and nothing else. $current: the history of the picture; the versions
# that hold now stand in both, and are taken from there so that they are in memory once.
function Read-StoreHistory([string]$root, [string]$cacheFolder, $files, $known, $current) {
  $script:StoreRoot = $root
  $script:StoreCacheFolder = $cacheFolder
  $wanted = New-Object 'System.Collections.Generic.List[object]'
  foreach ($file in $files) { if ($known.ContainsKey($file.FullName)) { $wanted.Add($file) } }
  $items = Read-OperationFiles $wanted
  $byPath = @{}
  foreach ($item in $items) {
    $byPath[[string]$item.path] = $item
    foreach ($change in @($item.operation.changes)) {
      $now = $current["$($change.entity)|$($change.recordId)"]
      if ($null -ne $now) { foreach ($version in $now) { if ($version.eventId -eq $item.operation.operationId) { $change.data = $version.record; break } } }
    }
  }
  $versions = @{}
  Add-StateVersions $versions $items $null
  return @{ versions=$versions; items=$byPath; known=$script:StoreCacheKnown; pending=$script:StoreCachePending;
    fromFolder=[int]$script:StoreReadFromFolder; files=$wanted.Count }
}

function Start-StoreHistory {
  if ($script:StoreHistoryRun -or $script:StoreHistoryFull -or $script:StoreHistoryFailed -or -not $script:StoreHistoryFiles) { return }
  try {
    $given = $script:StoreHistoryFiles
    $shell = [powershell]::Create()
    [void]$shell.AddScript({ param([string]$library, [string]$root, [string]$cacheFolder, $files, $known, $current)
      $ErrorActionPreference = 'Stop'
      . $library
      Read-StoreHistory $root $cacheFolder $files $known $current
    }).AddArgument((Join-Path $PSScriptRoot 'store.ps1')).AddArgument($script:StoreRoot).AddArgument($script:StoreCacheFolder)
    [void]$shell.AddArgument($given.files).AddArgument($given.known).AddArgument($given.current)
    $script:StoreHistoryRun = @{ shell=$shell; handle=$shell.BeginInvoke(); clock=[Diagnostics.Stopwatch]::StartNew() }
  } catch { $script:StoreHistoryRun = $null; $script:StoreHistoryFailed = $true }
}

# Whether the earlier versions can be had without waiting for them.
function Test-StoreHistoryReady {
  return ($null -ne $script:StoreHistoryFull -or $script:StoreHistoryFailed -or
    ($null -ne $script:StoreHistoryRun -and $script:StoreHistoryRun.handle.IsCompleted))
}

# All versions of the records as of the files the state began with; waits until they are here.
# Nothing when they could not be read aside.
function Receive-StoreHistory {
  if ($null -ne $script:StoreHistoryFull) { return $script:StoreHistoryFull }
  Start-StoreHistory
  $run = $script:StoreHistoryRun
  if (-not $run) { return $null }
  $found = $null
  try { $found = @($run.shell.EndInvoke($run.handle))[0] } catch { $found = $null }
  finally { try { $run.shell.Dispose() } catch { } }
  $script:StoreHistoryRun = $null
  if ($found -isnot [System.Collections.IDictionary] -or $found.versions -isnot [System.Collections.IDictionary]) {
    $script:StoreHistoryFailed = $true
    return $null
  }
  $script:StoreHistoryFull = $found.versions
  $script:StoreHistoryTidy = $true
  $script:StoreHistoryFiles = $null
  $script:StoreHistoryNote = @{ files=[int]$found.files; fromFolder=[int]$found.fromFolder; seconds=$run.clock.Elapsed.TotalSeconds }
  # The operations themselves are kept for as long as their files are what they were, and what
  # had to be read from the data folder is to be kept on this PC.
  $items = $found.items
  foreach ($path in @($script:StoreOperationCache.Keys)) { $items[$path] = $script:StoreOperationCache[$path] }
  $script:StoreOperationCache = $items
  $known = $found.known
  if ($known -isnot [System.Collections.IDictionary]) { $known = @{} }
  if ($null -ne $script:StoreCacheKnown) { foreach ($name in @($script:StoreCacheKnown.Keys)) { $known[$name] = $script:StoreCacheKnown[$name] } }
  $script:StoreCacheKnown = $known
  foreach ($name in @($found.pending.Keys)) { if (-not $script:StoreCachePending.ContainsKey($name)) { $script:StoreCachePending[$name] = $found.pending[$name] } }
  return $script:StoreHistoryFull
}

# Gives a partial state the earlier versions of its records, and the state that is kept too.
# What the state says the records are now does not change by it.
function Complete-StateHistory($state) {
  if (-not $state.partial) { return }
  $full = Receive-StoreHistory
  if ($null -eq $full) {
    # They could not be read aside: everything is read here, as without a picture. What is wrong
    # with the files is then said in the usual way.
    $batch = $script:StoreBatch
    $memo = $script:StoreStateMemo
    $script:StoreBatch = $null
    $script:StoreStateMemo = $null
    try {
      $script:StoreStateKept = $null
      $script:StoreStateFiles = $null
      $script:StoreStateListed = $false
      $script:StoreStateStale = $true
      $script:StoreCacheKnown = $null
      $script:StoreAhead = $null
      Reset-StorePicture
      $full = (Get-StoreState).history
    } finally {
      $script:StoreBatch = $batch
      $script:StoreStateMemo = $memo
    }
    $script:StoreHistoryFull = $full
  }
  foreach ($waiting in @($state, $script:StoreStateKept)) {
    if ($null -eq $waiting -or -not $waiting.partial) { continue }
    $versions = $full.Clone()
    foreach ($key in $waiting.late) {
      $own = $waiting.history[$key]
      if ($null -eq $own) { continue }
      $all = @()
      if ($versions.ContainsKey($key)) { $all = @($versions[$key]) }
      $ids = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
      foreach ($version in $all) { [void]$ids.Add([string]$version.eventId) }
      foreach ($version in $own) { if ($ids.Add([string]$version.eventId)) { $all += ,$version } }
      $versions[$key] = $all
    }
    $waiting.history = $versions
    $waiting.partial = $false
    $waiting.late = $null
  }
}

# What is done for the next start and for this one while nobody asks for anything (the server
# calls this between requests; both things run aside, so it never holds anyone up): the earlier
# versions are read and put in, and the picture is made again when enough has come since.
function Step-StoreAside {
  $state = $script:StoreStateKept
  if ($null -eq $state -or $script:StoreBatch) { return }
  if ($state.partial) {
    if ($script:StoreHistoryFailed) { return }
    Start-StoreHistory
    if (Test-StoreHistoryReady) { Complete-StateHistory $state }
    return
  }
  if ($script:StoreHistoryTidy) {
    # The texts the earlier versions were read from are of no more use: the memory is given back
    # now, while nobody waits, not when it happens to be needed.
    $script:StoreHistoryTidy = $false
    [GC]::Collect()
    return
  }
  if ($script:StorePictureRun) {
    if (-not $script:StorePictureRun.handle.IsCompleted) { return }
    $run = $script:StorePictureRun
    $script:StorePictureRun = $null
    try {
      [void]$run.shell.EndInvoke($run.handle)
      if ($run.folder -eq $script:StoreCacheFolder) { $script:StorePictureFiles = $run.files }
    } catch { } finally { try { $run.shell.Dispose() } catch { } }
    return
  }
  # Everything it is made from is kept on this PC first.
  if (-not $script:StoreCacheFolder -or $script:StoreCachePending.Count -gt 0) { return }
  $count = $script:StoreStateFiles.Count
  if ($count -lt $script:CachePictureFrom) { return }
  if (-not $script:StorePictureDue -and $script:StorePictureFiles -gt 0 -and $count - $script:StorePictureFiles -lt $script:StorePictureGrowth) { return }
  if ($script:StorePictureClock -and $script:StorePictureClock.Elapsed.TotalMinutes -lt $script:StorePictureEveryMinutes) { return }
  # The files are listed once more: a file this PC wrote goes in under what a listing says of it.
  $script:StoreStateQuick = $false
  $script:StoreStateListed = $false
  $state = Get-StoreState
  if ($state.partial -or $script:StoreCachePending.Count -gt 0) { return }
  $script:StorePictureClock = [Diagnostics.Stopwatch]::StartNew()
  # A file of this PC that no listing names: tried again later, not with every pause.
  if ($script:StoreStateOwn.Count -gt 0) { return }
  $script:StorePictureDue = $false
  # The tables of a state are never changed, a new state has new ones; only the list of the
  # files is, so the picture gets a copy of it.
  $given = @{ files=$script:StoreStateFiles.Clone(); records=$state.records; deleted=$state.deleted; history=$state.history;
    segments=@(([IO.DirectoryInfo]$script:StoreCacheFolder).GetFiles('seg-*.fdc') | ForEach-Object { [string]$_.Name }) }
  $shell = [powershell]::Create()
  [void]$shell.AddScript({ param([string]$library, [string]$folder, $given)
    $ErrorActionPreference = 'Stop'
    . $library
    Write-CachePicture $folder $given
  }).AddArgument((Join-Path $PSScriptRoot 'cache.ps1')).AddArgument($script:StoreCacheFolder).AddArgument($given)
  $script:StorePictureRun = @{ shell=$shell; handle=$shell.BeginInvoke(); files=$given.files.Count; folder=$script:StoreCacheFolder }
}

function Initialize-Store([string]$root, $schema) {
  $script:StoreRoot = [IO.Path]::GetFullPath($root)
  $script:StoreOperationCache = @{}
  $script:StoreTitleFolderCache = @{}
  $script:StoreStateKept = $null
  $script:StoreStateFiles = $null
  $script:StoreStateOwn = @{}
  $script:StoreStateStale = $true
  # What this PC keeps of the operation files of this data folder (lib/cache.ps1).
  $script:StoreCacheKnown = $null
  $script:StoreCacheLoaded = $null
  $script:StoreCachePending = @{}
  $script:StoreAhead = $null
  Reset-StorePicture
  $script:StorePictureLooked = $false
  $script:StorePictureDue = $false
  $script:StorePictureClock = $null
  $script:StoreCacheFolder = ''
  if ($script:StoreCacheRoot) { try { $script:StoreCacheFolder = Get-CacheFolder $script:StoreCacheRoot $script:StoreRoot } catch { $script:StoreCacheFolder = '' } }
  $script:StoreSchema = ConvertTo-Plain $schema
  if ($script:StoreSchema.schemaVersion -ne 2) { throw 'BAD_REQUEST:Schema version 2 is required' }
  [IO.Directory]::CreateDirectory($script:StoreRoot) | Out-Null
  [IO.Directory]::CreateDirectory((Join-Path $script:StoreRoot 'shared/operations')) | Out-Null
  $script:StoreTitlesFolder = Initialize-TitleRecordsFolder
  $manifestPath = Join-Path $script:StoreRoot 'workspace.json'
  if (-not [IO.File]::Exists($manifestPath)) {
    Write-NewJsonFile $manifestPath @{ workspaceId=[guid]::NewGuid().ToString(); schemaVersion=2;
      folderTemplateVersion=$script:StoreSchema.folderTemplate.version }
  }
  $manifest = Read-JsonFile $manifestPath
  if ($manifest.schemaVersion -ne 2 -or -not $manifest.workspaceId) { throw 'BAD_REQUEST:Invalid workspace manifest' }
  $script:StoreManifest = $manifest
  # What was read of the folders for work files belonged to the data folder that was open before.
  Reset-WorkFolderScans 'kept' -Forget
  # The folders for work files follow the layout too (lib/workfolders.ps1). This never keeps a
  # data folder from being opened.
  try { Update-WorkFolderLayout } catch { }
  # The folders for handing files over, and the list of the rows for other tools (lib/exchange.ps1).
  try { Initialize-Exchange } catch { }
  return $manifest
}

# The folder that holds the records of the titles, one folder for each title, named by its ID.
# Up to folder template 1 it was called "titles". A data folder from then is brought over when
# it is opened: the folder is renamed. When that cannot be done now (another PC has it open),
# the old name is used until the next time the data folder is opened.
$script:StoreTitlesName = '_Log'
$script:StoreLegacyTitlesName = 'titles'
$script:StoreTitlesFolder = $script:StoreTitlesName
function Initialize-TitleRecordsFolder {
  $new = Join-Path $script:StoreRoot $script:StoreTitlesName
  $old = Join-Path $script:StoreRoot $script:StoreLegacyTitlesName
  if ([IO.Directory]::Exists($old)) {
    if (-not [IO.Directory]::Exists($new)) {
      try { [IO.Directory]::Move($old, $new) } catch { return $script:StoreLegacyTitlesName }
    } else {
      # Both are there: a copy of the app from before the change opened the data folder since.
      # The titles it made are brought over; the folder goes when nothing is left in it.
      foreach ($folder in ([IO.DirectoryInfo]$old).GetDirectories()) {
        $target = Join-Path $new $folder.Name
        if (-not [IO.Directory]::Exists($target)) { try { [IO.Directory]::Move($folder.FullName, $target) } catch { } }
      }
      try { [IO.Directory]::Delete($old) } catch { }
    }
  }
  [IO.Directory]::CreateDirectory($new) | Out-Null
  return $script:StoreTitlesName
}
# Where the records of a title are kept.
function Get-TitleRecordsPath([string]$titleId) {
  return (Join-Path (Join-Path $script:StoreRoot $script:StoreTitlesFolder) $titleId)
}

function Get-WorkspaceInfo {
  $info = @{ path=$script:StoreRoot; workspaceId=$script:StoreManifest.workspaceId;
    schemaVersion=$script:StoreManifest.schemaVersion; storageFormat='json' }
  # Where the folders of the titles are kept (constraint work-folder-root; workFolderRootSet:
  # a place of their own was set), and the folders for handing files over (constraint data-exchange).
  try {
    $root = Get-WorkFolderRoot (Get-StoreState)
    $paths = Get-ExchangePaths
    $info.workFolderRoot = $root
    $info.workFolderRootSet = -not (Test-SameFolder $root $script:StoreRoot)
    $info.importFolder = [string]$paths.daily
    $info.exportFile = [string]$paths.structure
  } catch { }
  return $info
}

function Get-OperationFiles {
  $files = New-Object 'System.Collections.Generic.List[object]'
  # The folders are listed on every reading of the state (Get-StoreState compares the list with the
  # one it kept), so they are read with .NET directly, which is several times quicker than
  # Get-ChildItem. Like Get-ChildItem, hidden files and folders are left out.
  $hidden = [IO.FileAttributes]::Hidden
  $shared = [IO.DirectoryInfo](Join-Path $script:StoreRoot 'shared/operations')
  foreach ($file in $shared.GetFiles('op-*.json')) { if (-not ($file.Attributes -band $hidden)) { $files.Add($file) } }
  $titles = [IO.DirectoryInfo](Join-Path $script:StoreRoot $script:StoreTitlesFolder)
  foreach ($folder in $titles.GetDirectories()) {
    if ($folder.Attributes -band $hidden) { continue }
    if ($folder.Name -notmatch '^[0-9a-fA-F-]{36}$') { continue }
    $operationDir = Join-Path $folder.FullName 'operations'
    # A folder that was looked at before is listed straight away. Asking first whether its two
    # parts are there costs two more trips to a network share, for every title, every time.
    $listed = $null
    if ($script:StoreTitleFolderCache.ContainsKey($folder.FullName)) {
      try { $listed = ([IO.DirectoryInfo]$operationDir).GetFiles('op-*.json') } catch { $listed = $null }
    }
    if ($null -eq $listed) {
      $manifestPath = Join-Path $folder.FullName 'manifest.json'
      if (-not [IO.File]::Exists($manifestPath) -or -not [IO.Directory]::Exists($operationDir)) {
        throw "Corrupt title folder: $($folder.Name)"
      }
      if (-not $script:StoreTitleFolderCache.ContainsKey($folder.FullName)) {
        $manifest = Read-JsonFile $manifestPath
        if ($manifest.titleId -ne $folder.Name) { throw "Title manifest ID mismatch: $($folder.Name)" }
        $script:StoreTitleFolderCache[$folder.FullName] = $true
      }
      $listed = ([IO.DirectoryInfo]$operationDir).GetFiles('op-*.json')
    }
    foreach ($file in $listed) {
      if (-not ($file.Attributes -band $hidden)) { $files.Add($file) }
    }
  }
  return $files
}

# Field values are compared the way a person reads them: null and '' both mean "not set".
function Test-SameValue($left, $right) {
  $leftEmpty = $null -eq $left -or ($left -is [string] -and $left -eq '')
  $rightEmpty = $null -eq $right -or ($right -is [string] -and $right -eq '')
  if ($leftEmpty -or $rightEmpty) { return ($leftEmpty -and $rightEmpty) }
  if ($left -is [System.Collections.IDictionary]) {
    if ($right -isnot [System.Collections.IDictionary] -or $left.Count -ne $right.Count) { return $false }
    foreach ($key in @($left.Keys)) {
      if (-not $right.Contains($key)) { return $false }
      if (-not (Test-SameValue ($left[$key]) ($right[$key]))) { return $false }
    }
    return $true
  }
  if ($left -is [array]) {
    if ($right -isnot [array] -or $left.Count -ne $right.Count) { return $false }
    for ($index = 0; $index -lt $left.Count; $index++) {
      if (-not (Test-SameValue ($left[$index]) ($right[$index]))) { return $false }
    }
    return $true
  }
  if ($right -is [System.Collections.IDictionary] -or $right -is [array]) { return $false }
  if ($left -is [datetime]) { $left = $left.ToUniversalTime().ToString('o') }
  if ($right -is [datetime]) { $right = $right.ToUniversalTime().ToString('o') }
  if ($left -is [string] -or $right -is [string]) {
    return ($left -is [string] -and $right -is [string] -and $left -ceq $right)
  }
  if ($left -is [bool] -or $right -is [bool]) {
    return ($left -is [bool] -and $right -is [bool] -and $left -eq $right)
  }
  return ($left -eq $right)
}

function Get-LatestVersion($versions) {
  $latest = $null
  foreach ($candidate in @($versions)) {
    if ($null -eq $latest) { $latest = $candidate; continue }
    $order = [string]::CompareOrdinal([string]$candidate.occurredAt, [string]$latest.occurredAt)
    if ($order -eq 0) { $order = [string]::CompareOrdinal([string]$candidate.eventId, [string]$latest.eventId) }
    if ($order -gt 0) { $latest = $candidate }
  }
  return $latest
}

function Get-AncestorIds($byId, [string]$eventId) {
  $found = New-Object 'System.Collections.Generic.HashSet[string]'
  $pending = New-Object 'System.Collections.Generic.Queue[string]'
  $pending.Enqueue($eventId)
  while ($pending.Count -gt 0) {
    $version = $byId[$pending.Dequeue()]
    if ($null -eq $version) { continue }
    foreach ($parentId in $version.parents) {
      if ($parentId -and $found.Add([string]$parentId)) { $pending.Enqueue([string]$parentId) }
    }
  }
  return ,$found
}

# Fields that depend on each other are put right after two versions have been combined.
function Update-CombinedRecord([string]$entity, $record) {
  if ($entity -eq 'LanguageRow') {
    $sum = 0
    foreach ($key in @('bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount')) {
      $count = $record[$key]
      if ($count -is [int] -or $count -is [long] -or $count -is [double] -or $count -is [decimal]) { $sum += $count }
    }
    $total = $record.currentProposedTotal
    $record.manualBreakdownKnown = ($null -ne $total -and $total -isnot [string] -and $total -eq $sum)
  }
}

# Saves made from the same version of a record at the same time leave it with several newest
# versions ($heads). They are combined field by field against the version they were made from:
# a field changed on one side takes that side's value, and only a field changed to different
# values on several sides is a conflict that someone has to settle.
function Resolve-RecordHeads([string]$entity, $versions, $heads) {
  $ordered = @()
  $rest = @($heads)
  while ($rest.Count -gt 0) {
    $next = Get-LatestVersion $rest
    $ordered += ,$next
    $rest = @($rest | Where-Object { $_.eventId -ne $next.eventId })
  }
  $latest = $ordered[0]
  $entry = @{ record=$latest.record; headEventId=$latest.eventId; titleId=$latest.titleId }
  if ($ordered.Count -gt 1) {
    $byId = @{}
    foreach ($version in @($versions)) { $byId[[string]$version.eventId] = $version }
    $shared = $null
    foreach ($head in $ordered) {
      $ancestors = Get-AncestorIds $byId ([string]$head.eventId)
      if ($null -eq $shared) { $shared = $ancestors } else { $shared.IntersectWith($ancestors) }
    }
    # The version they were all made from is a shared ancestor that no other shared ancestor builds on.
    $inner = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($id in $shared) {
      if ($null -eq $byId[$id]) { continue }
      foreach ($parentId in $byId[$id].parents) { if ($parentId) { [void]$inner.Add([string]$parentId) } }
    }
    $nearest = @()
    foreach ($id in $shared) {
      if ($null -ne $byId[$id] -and -not $inner.Contains($id)) { $nearest += ,($byId[$id]) }
    }
    $base = @{}
    if ($nearest.Count -gt 0) { $base = (Get-LatestVersion $nearest).record }

    $record = @{}
    foreach ($key in @($latest.record.Keys)) { $record[$key] = $latest.record[$key] }
    $keys = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($head in $ordered) { foreach ($key in @($head.record.Keys)) { [void]$keys.Add([string]$key) } }
    $skipped = @($script:StoreBookkeepingFields) + @($script:StoreDerivedFields[$entity])
    $clashes = @()
    foreach ($key in $keys) {
      if ($key -in $skipped) { continue }
      # $ordered starts with the most recent version, so its value is the one shown meanwhile.
      $options = @()
      foreach ($head in $ordered) {
        $value = $head.record[$key]
        if (Test-SameValue $value ($base[$key])) { continue }
        $known = $false
        foreach ($option in $options) { if (Test-SameValue ($option.value) $value) { $known = $true; break } }
        if (-not $known) {
          $options += ,@{ eventId=$head.eventId; value=$value; actorMemberId=$head.actorMemberId;
            occurredAt=$head.occurredAt }
        }
      }
      if ($options.Count -gt 0) { $record[$key] = $options[0].value }
      if ($options.Count -gt 1) { $clashes += ,@{ key=$key; options=$options } }
    }
    Update-CombinedRecord $entity $record
    $entry.record = $record
    $entry.headEventIds = @($ordered | ForEach-Object { $_.eventId })
    if ($clashes.Count -gt 0) { $entry.conflict = @{ headEventIds=$entry.headEventIds; fields=$clashes } }
  }
  # Keep retired fields in the operation history only.
  if ($entity -eq 'LanguageRow') {
    foreach ($field in $script:StoreRetiredLanguageFields) { $entry.record.Remove($field) }
  }
  return $entry
}

# The texts of files, in the order of the paths. Many files (a data folder that is opened) are
# read several at a time: each lane is a PowerShell of its own that only reads. A file that
# cannot be read has no text here; whoever asked says which file it was.
function Read-TextFiles([string[]]$paths) {
  # Lists of anything, not of texts: in a list of texts "no text" would turn into an empty one.
  $texts = New-Object 'object[]' $paths.Count
  # What the server read ahead while it was starting (lib/local.ps1, Start-StoreReadAhead) is
  # taken first; only what is not among it is read now.
  $ahead = Get-StoreAhead
  if ($ahead -and $ahead.texts) {
    for ($index = 0; $index -lt $paths.Count; $index++) {
      if ($ahead.texts.ContainsKey($paths[$index])) { $texts[$index] = $ahead.texts[$paths[$index]] }
    }
  }
  $left = New-Object 'System.Collections.Generic.List[int]'
  for ($index = 0; $index -lt $paths.Count; $index++) { if ($null -eq $texts[$index]) { $left.Add($index) } }
  $lanes = [int]$script:StoreReadLanes
  if ($left.Count -ge $script:StoreReadLanesFrom -and $lanes -gt 1) {
    try {
      $pool = [runspacefactory]::CreateRunspacePool(1, $lanes)
      $pool.Open()
      try {
        $jobs = @()
        $size = [int][Math]::Ceiling($left.Count / $lanes)
        for ($at = 0; $at -lt $left.Count; $at += $size) {
          $slots = $left.GetRange($at, [Math]::Min($size, $left.Count - $at))
          $part = New-Object 'string[]' $slots.Count
          for ($index = 0; $index -lt $slots.Count; $index++) { $part[$index] = $paths[$slots[$index]] }
          $shell = [powershell]::Create()
          $shell.RunspacePool = $pool
          [void]$shell.AddScript({ param([string[]]$list)
            $encoding = New-Object System.Text.UTF8Encoding($false)
            $found = New-Object 'object[]' $list.Count
            for ($index = 0; $index -lt $list.Count; $index++) {
              try { $found[$index] = [IO.File]::ReadAllText($list[$index], $encoding) } catch { $found[$index] = $null }
            }
            ,$found }).AddArgument($part)
          $jobs += ,@{ shell=$shell; handle=$shell.BeginInvoke(); slots=$slots }
        }
        foreach ($job in $jobs) {
          try {
            $found = @($job.shell.EndInvoke($job.handle))[0]
            for ($index = 0; $index -lt $found.Count; $index++) { $texts[$job.slots[$index]] = $found[$index] }
          } finally { $job.shell.Dispose() }
        }
      } finally { $pool.Close(); $pool.Dispose() }
    } catch { }
  }
  # What the lanes did not bring (few files, or a lane that failed) is read here, one by one.
  for ($index = 0; $index -lt $paths.Count; $index++) {
    if ($null -ne $texts[$index]) { continue }
    try { $texts[$index] = [IO.File]::ReadAllText($paths[$index], $script:StoreUtf8) } catch { $texts[$index] = $null }
  }
  return ,$texts
}

# The operations of these files, in their order: for each the path, the title its folder is of
# (nothing for the shared folder), and the operation. A file is parsed once and then kept
# (StoreOperationCache), for as long as it keeps its size and the time it was written.
function Read-OperationFiles($files) {
  $items = New-Object 'System.Collections.Generic.List[object]'
  $unread = New-Object 'System.Collections.Generic.List[object]'
  foreach ($file in $files) {
    $path = [string]$file.FullName
    $stamp = "$($file.Length)|$($file.LastWriteTimeUtc.Ticks)"
    $item = $script:StoreOperationCache[$path]
    if (-not $item -or $item.stamp -ne $stamp) {
      $titleId = $null
      $parent = [IO.Directory]::GetParent($path).Parent
      if ($parent.Name -ne 'shared') { $titleId = $parent.Name }
      $item = @{ stamp=$stamp; operation=$null; path=$path; titleId=$titleId }
      $unread.Add($item)
    }
    $items.Add($item)
  }
  if ($unread.Count -gt 0) {
    # What this PC keeps of the files is taken first (lib/cache.ps1): a file is read from the
    # data folder only when it is not kept here, or is not the file that was kept (its size and
    # its time are other ones).
    if ($script:StoreCacheFolder) {
      Open-StoreCache
      if ($script:StoreCacheLoaded -and $script:StoreCacheLoaded.Count -gt 0) {
        $fromFolder = New-Object 'System.Collections.Generic.List[object]'
        foreach ($item in $unread) {
          $name = Get-CacheKey $script:StoreRoot ([string]$item.path)
          $kept = $null
          if ($name -and $script:StoreCacheKnown[$name] -eq $item.stamp) { $kept = $script:StoreCacheLoaded[$name] }
          if ($kept -is [System.Collections.IDictionary] -and $kept.schemaVersion -eq 2 -and $kept.operationId -and $kept.changes) { $item.operation = $kept }
          else { $fromFolder.Add($item) }
        }
        $unread = $fromFolder
      }
    }
    $script:StoreReadFromFolder = $unread.Count
    $paths = New-Object 'string[]' $unread.Count
    for ($index = 0; $index -lt $unread.Count; $index++) { $paths[$index] = [string]$unread[$index].path }
    # What was read ahead while the server started comes with its records already (lib/local.ps1).
    $ahead = Get-StoreAhead
    $aheadParsed = $null
    if ($ahead -and $ahead.parsed -is [System.Collections.IDictionary]) { $aheadParsed = $ahead.parsed }
    $texts = Read-TextFiles $paths
    for ($index = 0; $index -lt $unread.Count; $index++) {
      $item = $unread[$index]
      $operation = $null
      if ($aheadParsed -and $aheadParsed[$paths[$index]] -is [System.Collections.IDictionary] -and
          $null -ne $ahead.texts -and [object]::ReferenceEquals($ahead.texts[$paths[$index]], $texts[$index])) {
        $operation = $aheadParsed[$paths[$index]]
      } elseif ($null -ne $texts[$index]) { try { $operation = ConvertFrom-StoreJson $texts[$index] } catch { $operation = $null } }
      if ($operation -isnot [System.Collections.IDictionary]) { throw "Corrupt operation JSON: $($item.path)" }
      if ($operation.schemaVersion -ne 2 -or -not $operation.operationId -or -not $operation.changes) {
        throw "Invalid operation file: $($item.path)"
      }
      $item.operation = $operation
      Add-StoreCachePending ([string]$item.path) ([string]$item.stamp) ([string]$texts[$index])
    }
    # The operations that were kept stand in the lists now, and what was read ahead was used.
    $script:StoreCacheLoaded = $null
    $script:StoreAhead = $null
  }
  return ,$items
}

# Adds the versions of the records that these operations saved to the versions of each record.
# $touched (may be nothing): takes the keys of the records that got a version.
function Add-StateVersions($versions, $items, $touched) {
  foreach ($item in $items) {
    $operation = $item.operation
    $occurredAt = $operation.occurredAt
    if ($occurredAt -is [datetime]) { $occurredAt = $occurredAt.ToUniversalTime().ToString('o') }
    foreach ($change in @($operation.changes)) {
      if (-not $change.entity -or -not $change.recordId -or -not $change.data) {
        throw "Invalid operation change: $($item.path)"
      }
      if ($change.entity -in $script:StoreRetiredEntities) { continue }
      $key = "$($change.entity)|$($change.recordId)"
      if (-not $versions.ContainsKey($key)) { $versions[$key] = @() }
      elseif ($null -ne $touched) {
        # A file that is taken in a second time (once when this process wrote it, once from a
        # listing that names it another way) adds nothing.
        $known = $false
        foreach ($earlier in $versions[$key]) { if ([string]$earlier.eventId -eq [string]$operation.operationId) { $known = $true; break } }
        if ($known) { continue }
      }
      # A new list each time: the list a state before this one holds stays as it was.
      $versions[$key] += ,@{ entity=$change.entity; recordId=$change.recordId;
        eventId=$operation.operationId; parents=@($change.baseEventIds);
        record=$change.data; titleId=$item.titleId; occurredAt=[string]$occurredAt;
        actorMemberId=$operation.actorMemberId; origin=[string]$operation.origin }
      if ($null -ne $touched) { [void]$touched.Add($key) }
    }
  }
}

# Works out what each of these records is now from its versions (the history of the state), and
# puts it where it belongs: among the records, among the deleted rows of the overview (Schema v2
# constraint hierarchy-delete: they stay in the operation files and are left out of records, so
# nothing else reads them), or among the conflicts. Returns the conflicts it found.
# $fresh: the state is new and empty. Otherwise a record is first taken out of where it was, and
# a table that the state shares with the state before it is copied before it is changed.
function Update-StateEntries($state, $keys, [bool]$fresh) {
  $versions = $state.history
  $conflicts = New-Object System.Collections.ArrayList
  $own = @{}
  foreach ($key in $keys) {
    $recordVersions = @($versions[$key])
    if ($recordVersions.Count -eq 0) { continue }
    $entity = [string]$recordVersions[0].entity
    if (-not $fresh) {
      if ($state.deleted.ContainsKey($key)) { $state.deleted.Remove($key) }
      if ($state.records.ContainsKey($entity)) {
        if (-not $own.ContainsKey($entity)) { $state.records[$entity] = $state.records[$entity].Clone(); $own[$entity] = $true }
        $state.records[$entity].Remove([string]$recordVersions[0].recordId)
      }
    }
    # The newest versions are those no other version was made from. A record that was saved once has the one.
    $heads = $recordVersions
    if ($recordVersions.Count -gt 1) {
      $parentIds = New-Object 'System.Collections.Generic.HashSet[string]'
      foreach ($version in $recordVersions) {
        foreach ($parentId in $version.parents) { if ($parentId) { [void]$parentIds.Add([string]$parentId) } }
      }
      $heads = @()
      foreach ($version in $recordVersions) { if (-not $parentIds.Contains([string]$version.eventId)) { $heads += ,$version } }
    }
    if ($heads.Count -eq 0) {
      [void]$conflicts.Add(@{ key=$key; headEventIds=@() })
      continue
    }
    $first = $heads[0]
    if ($heads.Count -eq 1) {
      # Keep retired fields in the operation history only.
      if ($first.entity -eq 'LanguageRow') {
        foreach ($field in $script:StoreRetiredLanguageFields) { $first.record.Remove($field) }
      }
      $entry = @{ record=$first.record; headEventId=$first.eventId; titleId=$first.titleId }
    } else {
      $entry = Resolve-RecordHeads ([string]$first.entity) $recordVersions $heads
    }
    if ($script:StoreHierarchy.ContainsKey($entity) -and $entry.record.deletedAt) {
      $state.deleted[$key] = $entry
      continue
    }
    if ($entry.conflict) { [void]$conflicts.Add(@{ key=$key; headEventIds=$entry.conflict.headEventIds }) }
    if (-not $state.records.ContainsKey($entity)) { $state.records[$entity] = @{}; $own[$entity] = $true }
    $state.records[$entity][$first.recordId] = $entry
  }
  return ,$conflicts
}

# The state after more operation files came: the state before, with the records these operations
# saved worked out anew. The state before is left as it is - whoever still holds it reads what it
# read - and what did not change is shared between the two. Putting everything together again
# for every file that comes took a second for 6000 files, after each save of anyone (2026-11-20).
function Add-StateOperations($before, $items) {
  # A state that holds no earlier versions yet takes in what was made from the versions it holds;
  # for anything else the earlier versions are waited for.
  if ($before.partial -and -not (Test-OperationsFit $before $items)) { Complete-StateHistory $before }
  $versions = $before.history.Clone()
  $touched = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  Add-StateVersions $versions $items $touched
  $records = @{}
  foreach ($entity in @($before.records.Keys)) { $records[$entity] = $before.records[$entity] }
  $state = @{ records=$records; conflicts=@(); history=$versions; deleted=$before.deleted.Clone() }
  if ($before.partial) {
    $state.partial = $true
    $state.late = [System.Collections.Generic.HashSet[string]]::new([System.Collections.Generic.IEnumerable[string]]$touched, [StringComparer]::OrdinalIgnoreCase)
    $state.late.UnionWith($before.late)
  }
  $found = Update-StateEntries $state $touched $false
  $conflicts = @()
  foreach ($conflict in @($before.conflicts)) { if (-not $touched.Contains([string]$conflict.key)) { $conflicts += ,$conflict } }
  foreach ($conflict in $found) { $conflicts += ,$conflict }
  $state.conflicts = $conflicts
  return $state
}

function Get-StoreState {
  # While a batch of saves is open, the state is the one the batch keeps up to date (Start-StoreBatch).
  if ($script:StoreBatch) { return $script:StoreBatch.state }
  # While several sets are read for one request the records are put together once (Search-RecordSets).
  if ($script:StoreStateMemo) { return $script:StoreStateMemo }
  if (-not $script:StoreStateStale -and $null -ne $script:StoreStateKept) {
    # A request that only reads takes the state of a moment ago without listing the files again.
    if ($script:StoreStateQuick -and $script:StoreStateClock.ElapsedMilliseconds -lt $script:StoreStateListEvery) { return $script:StoreStateKept }
    # Within one request the files are listed once.
    if ($script:StoreStateRequest -and $script:StoreStateListed) { return $script:StoreStateKept }
  }
  $reading = [Diagnostics.Stopwatch]::StartNew()
  # The first state of a data folder begins with the picture this PC keeps, where there is one:
  # it is treated like a state of before, and what came since is found by the list of the files.
  $files = $null
  $first = $false
  if ($null -eq $script:StoreStateKept) {
    $files = Open-StorePicture
    $first = ($null -ne $script:StoreStateKept)
  }
  if ($null -eq $files) { $files = @(Get-OperationFiles) }
  $script:StoreStateListed = $true
  # The files are only ever added (by this PC or by another one that shares the folder). While
  # the list of them - each with its size and the time it was written - is what it was the last
  # time, the state of the last time still holds and is handed out again. When files were added
  # and nothing else changed, the state takes in what the new files say. Only when a file is
  # gone or is not what it was is everything put together again from all the files. Whoever
  # reads the state does not change it; a save that goes on working with it does so only after
  # writing its file, which makes the list a new one.
  $known = $script:StoreStateFiles
  $added = New-Object 'System.Collections.Generic.List[object]'
  $grown = ($null -ne $script:StoreStateKept -and $null -ne $known)
  if ($grown) {
    $same = 0
    foreach ($file in $files) {
      # One number for the size and the time together: a file that was written again has another time.
      $mark = $known[$file.FullName]
      if ($null -eq $mark) { $added.Add($file); continue }
      if ($mark -ne ($file.LastWriteTimeUtc.Ticks + $file.Length)) {
        # A file this process wrote itself, named by a listing for the first time: what the
        # listing says of it is taken (the file is in the state already, and is never written again).
        if (-not $script:StoreStateOwn.ContainsKey($file.FullName)) { $grown = $false; break }
        $known[$file.FullName] = [long]($file.LastWriteTimeUtc.Ticks + $file.Length)
        $ownItem = $script:StoreOperationCache[$file.FullName]
        if ($ownItem) { $ownItem.stamp = "$($file.Length)|$($file.LastWriteTimeUtc.Ticks)" }
        # What is waiting to be kept on this PC is kept under what the listing says of the file.
        $ownName = Get-CacheKey $script:StoreRoot ([string]$file.FullName)
        if ($ownName -and $script:StoreCachePending.ContainsKey($ownName)) {
          $script:StoreCachePending[$ownName].stamp = "$($file.Length)|$($file.LastWriteTimeUtc.Ticks)"
        }
      }
      if ($script:StoreStateOwn.Count -gt 0) { $script:StoreStateOwn.Remove($file.FullName) }
      $same++
    }
    if ($grown -and $same -ne $known.Count) { $grown = $false }
  }
  if ($grown -and $first) {
    # What the earlier versions will be read from: the files the picture was made from.
    $script:StoreHistoryFiles = @{ files=$files; known=$known.Clone(); current=$script:StoreStateKept.history }
    $script:StoreReadFromFolder = 0
  }
  if ($grown -and $added.Count -eq 0) {
    if ($first) {
      $script:StoreAhead = $null
      $script:StoreReadNote = @{ files=$files.Count; fromFolder=0; since=0; seconds=$reading.Elapsed.TotalSeconds }
    }
    $script:StoreStateStale = $false
    $script:StoreStateClock.Restart()
    return $script:StoreStateKept
  }
  if ($grown) {
    $items = Read-OperationFiles $added
    $state = Add-StateOperations $script:StoreStateKept $items
    foreach ($item in $items) { $script:StoreOperationCache[[string]$item.path] = $item }
    foreach ($file in $added) { $known[[string]$file.FullName] = [long]($file.LastWriteTimeUtc.Ticks + $file.Length) }
    if ($first) { $script:StoreReadNote = @{ files=$files.Count; fromFolder=[int]$script:StoreReadFromFolder; since=$added.Count; seconds=$reading.Elapsed.TotalSeconds } }
  } else {
    # A state that began with the picture has not read what the picture was made from.
    if ($script:StoreStateKept -and $script:StoreStateKept.partial) { $script:StoreCacheKnown = $null; $script:StoreAhead = $null }
    Reset-StorePicture
    $script:StoreStateKept = $null
    $script:StoreStateFiles = $null
    $script:StoreStateOwn = @{}
    $script:StoreReadFromFolder = 0
    $items = Read-OperationFiles $files
    # For whoever wants to say how the records came in (the server writes it to its window).
    $script:StoreReadNote = @{ files=$files.Count; fromFolder=[int]$script:StoreReadFromFolder; seconds=$reading.Elapsed.TotalSeconds }
    # Replacing the cache with the files seen in this pass also forgets files that were removed.
    $seen = @{}
    foreach ($item in $items) { $seen[[string]$item.path] = $item }
    $script:StoreOperationCache = $seen
    # history keeps every saved version of each record; a late save is compared against the one it was made from.
    $versions = @{}
    Add-StateVersions $versions $items $null
    $state = @{ records=@{}; conflicts=@(); history=$versions; deleted=@{} }
    $found = Update-StateEntries $state @($versions.Keys) $true
    $state.conflicts = @($found.ToArray())
    $known = @{}
    foreach ($file in $files) { $known[[string]$file.FullName] = [long]($file.LastWriteTimeUtc.Ticks + $file.Length) }
  }
  $script:StoreStateFiles = $known
  $script:StoreStateKept = $state
  $script:StoreStateStale = $false
  $script:StoreStateClock.Restart()
  return $state
}

function Test-MemberAdmin($state, [string]$memberId) {
  return [bool]($memberId -and $state.records.Member -and $state.records.Member[$memberId] -and
    $state.records.Member[$memberId].record.isAdmin -eq $true)
}

# Whether confidential things are shown to the member: an administrator, or a member allowed to see
# confidential titles, whose use was not stopped (constraints title-visibility, report-visibility).
function Test-SeesConfidential($state, [string]$memberId) {
  $member = if ($memberId -and $state.records.Member) { $state.records.Member[$memberId] } else { $null }
  return [bool]($member -and $member.record.active -ne $false -and
    ($member.record.isAdmin -eq $true -or $member.record.canViewConfidential -eq $true))
}

# Schema v2 constraint title-visibility: a public title is shown to every registered member, a
# confidential one to administrators and to members allowed to see confidential titles.
# A title that is shown can also be edited, so both modes give the same titles.
function Get-VisibleTitleIds($state, [string]$memberId, [string]$mode) {
  $visible = New-Object 'System.Collections.Generic.HashSet[string]'
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Title) { return ,$visible }
  $member = $state.records.Member[$memberId]
  # A member whose use was stopped sees no title (constraint member-admin).
  if (-not $member -or $member.record.active -eq $false) { return ,$visible }
  # A member whose role is "view only" sees the titles and edits none (constraint member-role).
  if ($mode -eq 'edit' -and (Test-MemberViewer $state $memberId)) { return ,$visible }
  $seesConfidential = Test-SeesConfidential $state $memberId
  foreach ($entry in $state.records.Title.Values) {
    if ($seesConfidential -or $entry.record.visibility -ne 'confidential') { [void]$visible.Add([string]$entry.record.id) }
  }
  return ,$visible
}

function Search-Records($query) {
  $query = ConvertTo-Plain $query
  $entity = [string]$query.entity
  if (-not $script:StoreSchema.entities.ContainsKey($entity)) { throw 'BAD_REQUEST:Unknown entity' }
  $state = Get-StoreState
  $visible = Get-VisibleTitleIds $state ([string]$query.memberId) 'view'
  $result = @()
  # The password records are never read out (constraint member-login).
  if ($entity -eq 'MemberCredential') { return $result }
  # Rates and budgets are read only by those who read amounts of money (constraint member-money).
  $readerId = [string]$query.memberId
  $seesMoney = Test-SeesMoney $state $readerId
  if (-not $seesMoney -and $entity -in $script:MoneyEntities) { return $result }
  # The ways of reading a file and the records of the imports are the administrators' to read
  # (constraint data-import): a setting names a folder of the PC.
  if ($entity -eq 'ImportRun' -and (Test-AnyAdmin $state) -and -not (Test-MemberAdmin $state $readerId)) { return $result }
  if (-not $state.records.ContainsKey($entity)) { return $result }
  $fields = @($script:StoreSchema.entities[$entity].fields | ForEach-Object key)
  if ($query.field -and $query.field -notin $fields) { throw 'BAD_REQUEST:Unknown field' }
  # What is the same for every record is settled before going through them (there may be thousands).
  $found = New-Object 'System.Collections.Generic.List[object]'
  $leavesOutDeleted = ($entity -in @('LanguageOption', 'CustomDateColumn', 'DailyMailTemplate'))
  $isTemplate = ($entity -eq 'DailyMailTemplate')
  $isReportPart = ($entity -in @('ReportBlock', 'SummaryReportVersion'))
  $reportReader = if ($entity -eq 'SummaryReport' -or $isReportPart) { Get-ReportReader $state $readerId $visible } else { $null }
  $wantedTitle = [string]$query.titleId
  $wantedId = $query.id
  $wantedField = [string]$query.field
  $wantedValue = [string]$query.value
  foreach ($entry in $state.records[$entity].Values) {
    if ($leavesOutDeleted -and $entry.record.deletedAt) { continue }
    # A template for the mail of a daily report that belongs to a member is read by that member alone (constraint daily-mail-template).
    if ($isTemplate -and $entry.record.ownerMemberId -and [string]$entry.record.ownerMemberId -ne $readerId) { continue }
    if ($entry.titleId -and -not $visible.Contains([string]$entry.titleId)) { continue }
    if ($wantedTitle -and [string]$entry.titleId -ne $wantedTitle) { continue }
    if ($wantedId -and $entry.record.id -ne $wantedId) { continue }
    if ($wantedField) {
      $candidate = $entry.record[$wantedField]
      if ($null -eq $candidate -or ([string]$candidate).IndexOf($wantedValue, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
    }
    # Schema v2 constraints summary-report, report-block, cross-title-report-visibility and
    # report-visibility: a report is read only by a member who sees every title it covers and, when
    # it is confidential, sees confidential things; its blocks and versions with it. Deleted ones,
    # and the weekly reports of the kind that is no longer used, are not read at all.
    # A member who does not read amounts opens the meeting material only (constraint member-money).
    if ($entity -eq 'SummaryReport' -and
        (-not (Test-ReportVisible $entry.record $reportReader) -or -not (Test-ReportKindOpen $state $readerId $entry.record))) { continue }
    if ($isReportPart) {
      $report = if ($state.records.SummaryReport) { $state.records.SummaryReport[[string]$entry.record.reportId] } else { $null }
      if ($entry.record.deletedAt -or -not $report -or -not (Test-ReportVisible $report.record $reportReader) -or
          -not (Test-ReportKindOpen $state $readerId $report.record)) { continue }
    }
    # What is left for such a member comes without its amounts: the old hand-typed budget of a
    # language row, the ledger of a submitted weekly report, the pages of a finalized report.
    if (-not $seesMoney) {
      if ($entity -eq 'LanguageRow') { $entry = Hide-LanguageRowMoney $entry }
      elseif ($entity -in @('WeeklySubmission', 'SummaryReportVersion')) {
        $masked = @{}
        foreach ($key in @($entry.Keys)) { $masked[$key] = $entry[$key] }
        $masked.record = if ($entity -eq 'WeeklySubmission') { Hide-WeeklyMoney $entry.record } else { Hide-ReportPagesMoney $entry.record }
        $entry = $masked
      }
    }
    # Where a login is required, the login names of the others are read by administrators only
    # (constraint member-login).
    if ($entity -eq 'Member') { $entry = Hide-MemberAccountNames $state $entry ([string]$query.memberId) }
    $found.Add($entry)
  }
  return $found.ToArray()
}

# One record as the member reads it through Search-Records, from the state at hand; nothing when
# the record is kept from the member.
function Get-RecordAsRead($state, [string]$entity, [string]$id, [string]$memberId) {
  $memo = $script:StoreStateMemo
  $script:StoreStateMemo = $state
  try { $found = @(Search-Records @{ entity=$entity; id=$id; memberId=$memberId }) } finally { $script:StoreStateMemo = $memo }
  if ($found.Count -ne 1) { return $null }
  return $found[0]
}

# Several sets of records in one answer, each read exactly as Search-Records reads it, in the order
# asked for. A page that shows many kinds of records asks for them at once instead of one request
# for each kind.
function Search-RecordSets($payload) {
  $payload = ConvertTo-Plain $payload
  if ($payload -isnot [hashtable]) { throw 'BAD_REQUEST:queries is required' }
  $queries = @($payload.queries)
  if ($queries.Count -lt 1 -or $queries.Count -gt 24) { throw 'BAD_REQUEST:queries must hold 1 to 24 entries' }
  $results = @()
  # Putting the records together from the operation files is what takes the time, and every search
  # does it. Here it is done once and all the sets are read from that one state; nothing is saved
  # in between, so they are also of the same moment.
  $script:StoreStateMemo = Get-StoreState
  try {
    foreach ($item in $queries) {
      if ($item -isnot [hashtable]) { throw 'BAD_REQUEST:Each query must be an object' }
      $query = @{ memberId = [string]$payload.memberId }
      foreach ($key in @('entity', 'titleId', 'id', 'field', 'value')) {
        if ($null -ne $item[$key]) { $query[$key] = [string]$item[$key] }
      }
      $records = @(Search-Records $query)
      $results += ,@{ records = $records; count = $records.Count }
    }
  } finally { $script:StoreStateMemo = $null }
  return @{ results = $results }
}

function Get-DefaultValue([string]$type) {
  if ($type.EndsWith('?')) { return $null }
  if ($type.EndsWith('[]')) { return ,@() }
  if ($type -eq 'boolean') { return $false }
  if ($type -eq 'JSON') { return @{} }
  if ($type.Contains(' | ')) { return $type.Split('|')[0].Trim() }
  if ($type -match '^(number|integer|positive integer|Count|Minutes|Hours|Percent|Money|RatePerHour)$') { return 0 }
  return ''
}

function Add-Operation([string]$directory, [string]$entity, [string]$recordId,
    $record, [string]$baseEventId, [string]$actorMemberId, [switch]$PublishAtomically, [string[]]$AlsoSupersedes = @()) {
  $parents = @()
  if ($baseEventId) { $parents += $baseEventId }
  foreach ($other in $AlsoSupersedes) { if ($other -and $other -ne $baseEventId) { $parents += $other } }
  if ($script:StoreBatch) { return (Add-StoreBatchChange $directory $entity $recordId $record $parents $actorMemberId) }
  $operationId = [guid]::NewGuid().ToString()
  $operation = @{ schemaVersion=2; operationId=$operationId; actorMemberId=$actorMemberId;
    occurredAt=[DateTime]::UtcNow.ToString('o'); changes=@(@{ entity=$entity;
      recordId=$recordId; baseEventIds=$parents; data=$record }) }
  # A save made by an import says so (Schema v2 constraint data-import).
  if ($script:ImportOrigin) { $operation['origin'] = 'import' }
  $file = Join-Path $directory ("op-$operationId.json")
  $writePath = if ($PublishAtomically) { Join-Path $directory ".pending-$operationId.tmp" } else { $file }
  $check = $null
  $written = ''
  try {
    Write-NewJsonFile $writePath $operation
    $written = [IO.File]::ReadAllText($writePath, $script:StoreUtf8)
    $check = ConvertFrom-StoreJson $written
    if ($check.operationId -ne $operationId) { throw 'Saved operation differs from source' }
    if ($PublishAtomically) { [IO.File]::Move($writePath, $file) }
  } catch {
    # What is in the folder now is not known: the next reading of the state lists the files.
    $script:StoreStateStale = $true
    throw
  } finally {
    if ($PublishAtomically -and [IO.File]::Exists($writePath)) { [IO.File]::Delete($writePath) }
  }
  Add-OwnOperationFile $file $check $written
  return $operationId
}

function Get-ParentTitleId($state, $record, [string]$parentEntity, [string]$parentKey) {
  $parentId = $record[$parentKey]
  if ($parentId -isnot [string] -or -not $parentId -or -not $state.records[$parentEntity] -or
      -not $state.records[$parentEntity][$parentId].titleId) {
    throw "BAD_REQUEST:An existing $parentKey is required"
  }
  $parent = $state.records[$parentEntity][$parentId]
  $record[$parentKey] = $parent.record.id
  return [string]$parent.titleId
}

function ConvertTo-CalendarDate($value) {
  $parsedDate = [datetime]::MinValue
  if ($value -is [string] -and [datetime]::TryParseExact($value, 'yyyy-MM-dd',
      [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsedDate)) {
    return $parsedDate
  }
  return $null
}

function Get-WeekStartDate($value) {
  $date = ConvertTo-CalendarDate $value
  if ($null -eq $date -or $date.DayOfWeek -ne [DayOfWeek]::Monday -or $date -gt [datetime]::MaxValue.Date.AddDays(-6)) {
    throw 'BAD_REQUEST:weekStartDate must be a valid Monday (yyyy-MM-dd)'
  }
  return $date
}

function Assert-DailyWorkEntry($record) {
  if ($null -eq (ConvertTo-CalendarDate $record.workDate)) { throw 'BAD_REQUEST:workDate must be a valid date (yyyy-MM-dd)' }
  $minutes = $record.minutes
  if (($minutes -isnot [int] -and $minutes -isnot [long] -and $minutes -isnot [double] -and $minutes -isnot [decimal]) -or
      $minutes -lt 0 -or $minutes -gt [int]::MaxValue -or $minutes -ne [math]::Truncate([double]$minutes)) {
    throw 'BAD_REQUEST:minutes must be a nonnegative whole number'
  }
  $record.minutes = [int]$minutes
  # Work that an import brings from another system keeps the time it has there, to the minute,
  # and may have none (Schema v2 constraint data-import).
  if ($script:ImportOrigin) {
    if ($record.minutes -gt 1440) { throw 'BAD_REQUEST:The time of imported work is 0 to 1440 whole minutes' }
  }
  # Schema v2 constraint daily-work-minutes-step. No time at all is a time too (2026-12-02): a
  # record may say what was done, or what a row stands at, on a day nothing was worked on it.
  elseif ($record.minutes -gt 1440 -or ($record.minutes % 30) -ne 0) {
    throw 'BAD_REQUEST:minutes must be a multiple of 30 between 0 and 1440'
  }
  if ($record.kind -isnot [string] -or $record.kind -cnotin @('direct', 'indirect')) {
    throw 'BAD_REQUEST:kind must be direct or indirect'
  }
  if ($record.memberMemberId -isnot [string] -or -not $record.memberMemberId) {
    throw 'BAD_REQUEST:memberMemberId is required'
  }
}

# Daily records of one language row are ordered by work date, then by when they were last saved.
function Get-DailyWorkOrderKey($record) {
  $saved = $record.updatedAt
  if ($saved -is [datetime]) { $saved = $saved.ToUniversalTime().ToString('o') }
  return ([string]$record.workDate) + '|' + ([string]$saved)
}

# Schema v2 constraint daily-work-current-values (redone 2026-11-18). A submitted daily record
# keeps the cumulative proposed count, its breakdown and the progress of its language row on its
# work date, and what it keeps does not follow the row afterwards. The values are settled when
# the record is submitted: a value nobody typed is the one the row has at that moment (for the
# newest work date), a value that was typed stays as typed and is written to the row as well.
# The records of one row and one work date carry the same values. Only submitted records take
# part (daily-work-submit): a draft keeps what was typed into it. Changing the row in the
# overview, and cancelling a record or taking it back to a draft, leave the other side alone.

# The breakdown of the proposed count: the field of the daily record, and the field of the row.
$script:DailyBreakdownFields = [ordered]@{ bugSAtWorkDate='bugS'; bugAAtWorkDate='bugA'; bugBAtWorkDate='bugB';
  bugQAtWorkDate='bugQ'; bugVAtWorkDate='bugV'; opinionCountAtWorkDate='opinionCount' }

function Test-StoreNumber($value) {
  return ($value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal])
}

# The breakdown a daily record keeps, by the names of the row's fields; nothing when it keeps none.
function Get-DailyWorkBreakdown($work) {
  $found = @{}
  foreach ($field in $script:DailyBreakdownFields.Keys) {
    if (-not (Test-StoreNumber $work[$field])) { return $null }
    $found[[string]$script:DailyBreakdownFields[$field]] = $work[$field]
  }
  return $found
}

function Set-DailyWorkBreakdown($work, $breakdown) {
  foreach ($field in $script:DailyBreakdownFields.Keys) {
    $work[$field] = if ($null -ne $breakdown) { $breakdown[[string]$script:DailyBreakdownFields[$field]] } else { $null }
  }
}

function Get-BreakdownSum($breakdown) {
  $sum = 0
  foreach ($count in @($breakdown.Values)) { $sum += $count }
  return $sum
}

function Test-SameBreakdown($one, $other) {
  if ($null -eq $one -or $null -eq $other) { return ($null -eq $one -and $null -eq $other) }
  foreach ($key in $script:DailyBreakdownFields.Values) { if (-not (Test-SameValue $one[[string]$key] $other[[string]$key])) { return $false } }
  return $true
}

# The breakdown of a language row, while its total follows it: no total was typed, or the typed
# total is the sum of the breakdown. Otherwise the row has a total and no breakdown that goes with it.
function Get-LanguageRowBreakdown($row) {
  if ($null -ne $row.currentProposedTotal -and $row.manualBreakdownKnown -ne $true) { return $null }
  $found = @{}
  foreach ($key in $script:DailyBreakdownFields.Values) {
    $count = $row[[string]$key]
    $found[[string]$key] = if ((Test-StoreNumber $count) -and $count -gt 0) { $count } else { 0 }
  }
  return $found
}

# The proposed total the overview shows: the typed total, or else the sum of the breakdown.
function Get-LanguageRowProposed($row) {
  $total = $row.currentProposedTotal
  if ($null -ne $total -and $total -isnot [string]) { return $total }
  $sum = 0
  foreach ($key in @('bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount')) {
    $count = $row[$key]
    if (($count -is [int] -or $count -is [long] -or $count -is [double] -or $count -is [decimal]) -and $count -gt 0) { $sum += $count }
  }
  return $sum
}

# The daily records by the language row they are of. Made once for a state, and kept up to date
# while a batch of saves works with that state (Add-StoreBatchChange): going through every daily
# record for each one that is saved made an import slower with every line (2026-11-21).
function Get-DailyWorkByRow($state) {
  if ($state.ContainsKey('dailyWorkByRow')) { return $state.dailyWorkByRow }
  $byRow = @{}
  if ($state.records.DailyWorkEntry) {
    foreach ($entry in $state.records.DailyWorkEntry.Values) {
      $ofRow = [string]$entry.record.languageRowId
      if (-not $ofRow) { continue }
      if (-not $byRow.ContainsKey($ofRow)) { $byRow[$ofRow] = @{} }
      $byRow[$ofRow][[string]$entry.record.id] = $entry
    }
  }
  $state.dailyWorkByRow = $byRow
  return $byRow
}

# The daily records of a language row that count and carry both values, leaving out one record.
function Get-DailyWorkOfRow($state, [string]$rowId, [string]$exceptId) {
  $found = @()
  if (-not $state.records.DailyWorkEntry) { return ,$found }
  $ofRow = (Get-DailyWorkByRow $state)[$rowId]
  if (-not $ofRow) { return ,$found }
  foreach ($entry in $ofRow.Values) {
    $work = $entry.record
    if ($work.id -eq $exceptId -or $work.languageRowId -ne $rowId -or $work.kind -ne 'direct' -or $work.voidedAt -or
        $work.status -ne 'submitted') { continue }
    if ($null -eq $work.proposedTotalAtWorkDate -or $null -eq $work.progressAtWorkDate) { continue }
    $found += ,$entry
  }
  return ,$found
}

# Writes what was typed into a daily record to its language row. A value that is $null is not
# written. A breakdown replaces the six counts of the row and ends a typed total, so that the
# total follows the breakdown; without one, the proposed count becomes the typed total.
function Set-LanguageRowMetrics($state, [string]$rowId, $proposed, $progress, $breakdown, [string]$actorMemberId, [string]$operationDir, [string]$now) {
  $rowEntry = $null
  if ($state.records.LanguageRow) { $rowEntry = $state.records.LanguageRow[$rowId] }
  if ($null -eq $rowEntry -or $rowEntry.conflict) { return $false }
  $next = ConvertTo-Plain $rowEntry.record
  $changed = $false
  if ($null -ne $breakdown) {
    foreach ($key in $script:DailyBreakdownFields.Values) {
      if (-not (Test-SameValue ($next[[string]$key]) ($breakdown[[string]$key]))) { $next[[string]$key] = $breakdown[[string]$key]; $changed = $true }
    }
    if ($null -ne $next.currentProposedTotal) { $next.currentProposedTotal = $null; $changed = $true }
  }
  # A total that already equals the sum of the breakdown is left to follow the breakdown.
  elseif ($null -ne $proposed -and -not (Test-SameValue (Get-LanguageRowProposed $next) $proposed)) { $next.currentProposedTotal = $proposed; $changed = $true }
  if ($null -ne $progress -and -not (Test-SameValue ($next.currentProgressPercent) $progress)) { $next.currentProgressPercent = $progress; $changed = $true }
  if (-not $changed) { return $false }
  Update-CombinedRecord 'LanguageRow' $next
  $next.updatedAt = $now
  $next.updatedByMemberId = $actorMemberId
  $supersedes = @()
  if ($rowEntry.headEventIds) { $supersedes = @($rowEntry.headEventIds) }
  $headId = Add-Operation $operationDir 'LanguageRow' ([string]$next.id) $next ([string]$rowEntry.headEventId) $actorMemberId -PublishAtomically -AlsoSupersedes $supersedes
  # A later step of the same save builds on this version.
  $rowEntry.record = $next
  $rowEntry.headEventId = $headId
  $rowEntry.Remove('headEventIds')
  return $true
}

function Set-DailyWorkMetrics($entry, $proposed, $progress, $breakdown, [string]$actorMemberId, [string]$operationDir, [string]$now) {
  if ($entry.conflict) { return $false }
  if ((Test-SameValue ($entry.record.proposedTotalAtWorkDate) $proposed) -and
      (Test-SameValue ($entry.record.progressAtWorkDate) $progress) -and
      (Test-SameBreakdown (Get-DailyWorkBreakdown $entry.record) $breakdown)) { return $false }
  $next = ConvertTo-Plain $entry.record
  $next.proposedTotalAtWorkDate = $proposed
  $next.progressAtWorkDate = $progress
  Set-DailyWorkBreakdown $next $breakdown
  $next.updatedAt = $now
  $next.updatedByMemberId = $actorMemberId
  $supersedes = @()
  if ($entry.headEventIds) { $supersedes = @($entry.headEventIds) }
  Add-Operation $operationDir 'DailyWorkEntry' ([string]$next.id) $next ([string]$entry.headEventId) $actorMemberId -AlsoSupersedes $supersedes | Out-Null
  return $true
}

function Test-DailyWorkCarriesValues($work) {
  return ($work.kind -eq 'direct' -and -not $work.voidedAt -and $work.status -eq 'submitted' -and
    $null -ne $work.proposedTotalAtWorkDate -and $null -ne $work.progressAtWorkDate)
}

# Before a daily record is saved: settles the values it keeps, and tells which of them were typed
# (those are written to the language row afterwards, when the record is of the newest work date).
#   - A record that is submitted for the first time (or moved to another row or date) says for
#     each value whether the box was left as it started (the inherited flags). A value left alone
#     is replaced by what the row has now, when the record is of the newest work date: the box
#     may have been filled a while ago.
#   - A record that was submitted before keeps what it kept; only a value that differs from it
#     counts as typed.
#   - A breakdown is typed when the record carries one that it did not keep before. The count
#     is then the sum of it. A count typed without a breakdown leaves the record without one.
function Set-DailyWorkValues($state, $record, $before) {
  $intent = @{ newest=$false; proposed=$false; progress=$false; breakdown=$false }
  $given = @($script:DailyBreakdownFields.Keys | Where-Object { $null -ne $record[$_] })
  if ($given.Count -gt 0 -and $given.Count -lt $script:DailyBreakdownFields.Count) {
    throw 'BAD_REQUEST:The breakdown of a daily record is given whole or not at all'
  }
  $breakdown = Get-DailyWorkBreakdown $record
  $old = $null
  if ($before -and (Test-DailyWorkCarriesValues $before)) { $old = $before }
  $typedBreakdown = ($null -ne $breakdown -and -not ($old -and (Test-SameBreakdown $breakdown (Get-DailyWorkBreakdown $old))))
  if ($typedBreakdown) { $record.proposedTotalAtWorkDate = Get-BreakdownSum $breakdown }
  if (-not (Test-DailyWorkCarriesValues $record)) {
    # A draft keeps what was typed; a breakdown that does not add up to its count is not kept.
    if ($null -ne $breakdown -and -not (Test-SameValue (Get-BreakdownSum $breakdown) ($record.proposedTotalAtWorkDate))) {
      Set-DailyWorkBreakdown $record $null
    }
    return $intent
  }
  $rowId = [string]$record.languageRowId
  $row = $null
  if ($state.records.LanguageRow -and $state.records.LanguageRow[$rowId]) { $row = $state.records.LanguageRow[$rowId].record }
  $newest = $true
  $sameDay = @()
  foreach ($entry in (Get-DailyWorkOfRow $state $rowId ([string]$record.id))) {
    $order = [string]::CompareOrdinal([string]$entry.record.workDate, [string]$record.workDate)
    if ($order -gt 0) { $newest = $false }
    if ($order -eq 0) { $sameDay += ,$entry }
  }
  # What a row has now is what it measured last, by the day and value by value (Schema v2
  # constraint language-row-day). A count or a progress recorded for a later day - read from a
  # file, typed in the overview - stays the value of now when a daily record of an earlier day
  # is saved; the other of the two may still be the newest and go to the row.
  $later = Test-LaterRowDay $state $rowId ([string]$record.workDate)
  $newestProposed = $newest -and -not $later.proposed
  $newestProgress = $newest -and -not $later.progress
  $intent.newest = ($newestProposed -or $newestProgress)
  $intent.newestProposed = $newestProposed
  $intent.newestProgress = $newestProgress
  $fresh = (-not $old -or [string]$old.languageRowId -ne $rowId -or [string]$old.workDate -ne [string]$record.workDate)
  if ($typedBreakdown) {
    $intent.breakdown = $true
    $intent.proposed = $true
  } else {
    $typed = if ($fresh) { $record.proposedWasInherited -ne $true }
      else { -not (Test-SameValue ($record.proposedTotalAtWorkDate) ($old.proposedTotalAtWorkDate)) }
    if ($typed) {
      $intent.proposed = $true
      if ($null -ne $breakdown -and -not (Test-SameValue (Get-BreakdownSum $breakdown) ($record.proposedTotalAtWorkDate))) {
        Set-DailyWorkBreakdown $record $null
      }
    } elseif ($fresh -and $newestProposed -and $row) {
      $record.proposedTotalAtWorkDate = Get-LanguageRowProposed $row
      Set-DailyWorkBreakdown $record (Get-LanguageRowBreakdown $row)
    } elseif ($null -eq $breakdown) {
      # A record of an earlier date that takes its count from another record of that date takes the breakdown too.
      foreach ($entry in $sameDay) {
        $shared = Get-DailyWorkBreakdown $entry.record
        if ($null -ne $shared -and (Test-SameValue (Get-BreakdownSum $shared) ($record.proposedTotalAtWorkDate))) {
          Set-DailyWorkBreakdown $record $shared
          break
        }
      }
    }
  }
  $typedProgress = if ($fresh) { $record.progressWasInherited -ne $true }
    else { -not (Test-SameValue ($record.progressAtWorkDate) ($old.progressAtWorkDate)) }
  if ($typedProgress) { $intent.progress = $true }
  elseif ($fresh -and $newestProgress -and $row -and (Test-StoreNumber $row.currentProgressPercent)) {
    $record.progressAtWorkDate = $row.currentProgressPercent
  }
  return $intent
}

# After a daily record was saved. The other records of its row and work date take its values;
# what was typed into a record of the newest work date is written to the language row.
# Returns the language rows and the other daily records it updated.
function Sync-AfterDailyWork($state, $record, $intent, [string]$actorMemberId, [string]$operationDir, [string]$now) {
  $result = @{ rows=@(); daily=@() }
  if (-not (Test-DailyWorkCarriesValues $record)) { return $result }
  $rowId = [string]$record.languageRowId
  $breakdown = Get-DailyWorkBreakdown $record
  foreach ($entry in (Get-DailyWorkOfRow $state $rowId ([string]$record.id))) {
    if ([string]$entry.record.workDate -ne [string]$record.workDate) { continue }
    if (Set-DailyWorkMetrics $entry ($record.proposedTotalAtWorkDate) ($record.progressAtWorkDate) $breakdown `
        $actorMemberId $operationDir $now) { $result.daily += [string]$entry.record.id }
  }
  if ($intent -and $intent.newest -and ($intent.proposed -or $intent.progress)) {
    # Each of the two goes to the row where no later day holds it (Set-DailyWorkValues).
    $proposed = $null
    $progress = $null
    $typedBreakdown = $null
    if ($intent.proposed -and $intent.newestProposed) {
      $proposed = $record.proposedTotalAtWorkDate
      if ($intent.breakdown) { $typedBreakdown = $breakdown }
    }
    if ($intent.progress -and $intent.newestProgress) { $progress = $record.progressAtWorkDate }
    if (($null -ne $proposed -or $null -ne $progress) -and
        (Set-LanguageRowMetrics $state $rowId $proposed $progress $typedBreakdown $actorMemberId $operationDir $now)) { $result.rows += $rowId }
  }
  return $result
}

# A value written through the API must match the field type declared in Schema v2.
# An empty string means "not set" for IDs, dates and instants.
function Assert-SchemaValue([string]$key, [string]$type, $value) {
  $nullable = $type.EndsWith('?')
  $base = $type.TrimEnd('?')
  $message = "BAD_REQUEST:Invalid value for $key ($type)"
  if ($null -eq $value) {
    if ($nullable) { return }
    throw $message
  }
  if ($base.Contains(' | ')) {
    $allowed = @($base.Split('|') | ForEach-Object { $_.Trim() })
    if ($value -isnot [string] -or $value -cnotin $allowed) { throw $message }
    return
  }
  if ($base -in @('JSON', 'JSON[]', 'RichContent', 'WeeklySnapshotSection[]')) { return }
  if ($base -eq 'Id[]') {
    if ($value -isnot [array]) { throw $message }
    foreach ($item in $value) { if ($item -isnot [string]) { throw $message } }
    return
  }
  if ($base -eq 'boolean') {
    if ($value -isnot [bool]) { throw $message }
    return
  }
  if ($base -in @('string', 'URL', 'Link', 'Id', 'Date', 'Instant')) {
    if ($base -eq 'Instant' -and ($value -is [datetime] -or $value -is [DateTimeOffset])) { return }
    if ($value -isnot [string]) { throw $message }
    if ($value -eq '') { return }
    if ($base -eq 'Date' -and $null -eq (ConvertTo-CalendarDate $value)) { throw $message }
    if ($base -in @('URL', 'Link')) {
      # Schema v2 constraint link-address: a URL is a web address; a Link may also be the path of
      # a folder on a drive (C:\...) or on a share (\\server\share...).
      $address = $null
      $isWeb = [uri]::TryCreate($value, [UriKind]::Absolute, [ref]$address) -and $address.Scheme -cin @('http', 'https')
      $isFolder = $base -eq 'Link' -and $value -match '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)'
      if ($value.Length -gt 2048 -or (-not $isWeb -and -not $isFolder)) { throw $message }
    }
    if ($base -eq 'Instant') {
      $instant = [DateTimeOffset]::MinValue
      if (-not [DateTimeOffset]::TryParse($value, [Globalization.CultureInfo]::InvariantCulture,
          [Globalization.DateTimeStyles]::None, [ref]$instant)) { throw $message }
    }
    return
  }
  if ($base -in @('number', 'Count', 'Minutes', 'positive integer', 'Percent', 'Hours', 'Money', 'RatePerHour')) {
    if ($value -isnot [int] -and $value -isnot [long] -and $value -isnot [double] -and $value -isnot [decimal]) { throw $message }
    if ($base -eq 'number') { return }
    if ($value -lt 0) { throw $message }
    if ($base -in @('Count', 'Minutes', 'positive integer') -and $value -ne [math]::Truncate([double]$value)) { throw $message }
    if ($base -eq 'positive integer' -and $value -lt 1) { throw $message }
    if ($base -eq 'Percent' -and $value -gt 100) { throw $message }
    return
  }
  throw "BAD_REQUEST:Schema type $type of $key is not supported"
}

function Get-RecordTitleId([string]$entity, $record, $request, $state) {
  $storage = $script:StoreSchema.entities[$entity].storage
  switch ($storage.kind) {
    'shared' { return $null }
    'title' {
      if ($entity -eq 'Title') { return [string]$record.id }
      if ($entity -eq 'Task') { return Get-ParentTitleId $state $record 'Version' 'versionId' }
      if ($entity -eq 'LanguageRow') { return Get-ParentTitleId $state $record 'Task' 'taskId' }
      if ($entity -eq 'BudgetRevision') { return Get-ParentTitleId $state $record 'LanguageRow' 'languageRowId' }
      if ($entity -eq 'WeeklyNote') { return Get-ParentTitleId $state $record 'Task' 'taskId' }
      if ($entity -eq 'CustomDateValue') {
        # A column of one title holds values for the rows of that title; what a row holds in a
        # column for every title belongs to the title of the row (constraint custom-date-value).
        $column = $null
        if ($record.columnId -is [string] -and $record.columnId -and $state.records.CustomDateColumn) {
          $column = $state.records.CustomDateColumn[$record.columnId]
        }
        if ($null -eq $column) { throw 'BAD_REQUEST:An existing columnId is required' }
        $record.columnId = [string]$column.record.id
        if ($column.titleId) { return [string]$column.titleId }
        return Get-ParentTitleId $state $record ([string]$record.rowEntity) 'rowId'
      }
      if ($record.titleId) { return [string]$record.titleId }
      if ($request.titleId) { return [string]$request.titleId }
      throw 'BAD_REQUEST:titleId is required for this entity'
    }
    'conditional' {
      if ($entity -eq 'DailyWorkEntry') {
        if ($record.kind -eq 'indirect') { return $null }
        return Get-ParentTitleId $state $record 'LanguageRow' 'languageRowId'
      }
      if ($entity -eq 'SummaryReport' -and $record.scopeKind -ne 'title') { return $null }
      # A column without a title is there for every title (constraint custom-date-column).
      if ($entity -eq 'CustomDateColumn' -and -not $record.titleId) { return $null }
      if ($record.titleId) { return [string]$record.titleId }
      if ($record.scopeTitleId) { return [string]$record.scopeTitleId }
      if ($request.titleId) { return [string]$request.titleId }
      throw 'BAD_REQUEST:titleId is required for this record'
    }
    'same-as-parent' {
      if ($request.titleId) { return [string]$request.titleId }
      if ($state.records.SummaryReport -and $state.records.SummaryReport[$record.reportId]) {
        return $state.records.SummaryReport[$record.reportId].titleId
      }
      return $null
    }
    default { throw 'BAD_REQUEST:Unknown storage scope' }
  }
}

function Save-Record($request, [switch]$DeleteLanguageOption) {
  $request = ConvertTo-Plain $request
  $changesLanguageReference = $request.entity -eq 'LanguageRow' -and (-not $request.baseEventId -or
    ($request.data -is [System.Collections.IDictionary] -and $request.data.Contains('languageOptionId')))
  $isBudgetWrite = $request.entity -in $script:BudgetEntities
  if ($isBudgetWrite) {
    $lockName = '.budget.lock'
    $lockError = 'CONFLICT:Rates or budgets are being updated'
  } elseif ($request.entity -eq 'LanguageOption' -or $changesLanguageReference) {
    $lockName = '.language-options.lock'
    $lockError = 'CONFLICT:Language options are being updated'
  } elseif ($request.entity -eq 'SummaryReportVersion') {
    # Two PCs that finalize a report at one moment would both take the same version number.
    $lockName = '.report-versions.lock'
    $lockError = 'CONFLICT:A report is being finalized'
  } else { return (Save-RecordCore $request) }
  $lockPath = Join-Path $script:StoreRoot "shared/operations/$lockName"
  try {
    $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  } catch [IO.IOException] {
    if (($_.Exception.HResult -band 0xffff) -in @(32, 33)) { throw $lockError }
    throw
  }
  try { return (Save-RecordCore $request -DeleteLanguageOption:$DeleteLanguageOption) } finally { $lock.Dispose() }
}

# Schema v2 constraint title-color. Titles that were saved before colours were given out get one
# each, in the order they are listed: every time the colour the fewest titles have. Only the
# titles the member can change are touched. Returns the IDs of the titles that got a colour.
function Set-MissingTitleColors($request) {
  $request = ConvertTo-Plain $request
  $state = Get-StoreState
  $memberId = [string]$request.memberId
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  $updatedIds = @()
  if (-not $state.records.Title) { return @{ updatedIds=$updatedIds } }
  $palette = @('purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink')
  $used = @{}
  foreach ($name in $palette) { $used[$name] = 0 }
  $titles = @($state.records.Title.Values | Sort-Object @{ Expression={ ConvertTo-SortOrder $_.record.sortOrder } },
    @{ Expression={ [string]$_.record.createdAt } }, @{ Expression={ [string]$_.record.id } })
  foreach ($entry in $titles) { if ($entry.record.color -cin $palette) { $used[[string]$entry.record.color]++ } }
  $editable = Get-VisibleTitleIds $state $memberId 'edit'
  foreach ($entry in $titles) {
    if ($entry.record.color -cin $palette) { continue }
    $color = $palette[0]
    foreach ($name in $palette) { if ($used[$name] -lt $used[$color]) { $color = $name } }
    # A title this member cannot change still takes its place in the count, so the colours come
    # out the same whoever opens the workspace first.
    $used[$color]++
    $titleId = [string]$entry.record.id
    if ($entry.conflict -or -not $editable.Contains($titleId)) { continue }
    Save-Record @{ entity='Title'; memberId=$memberId; titleId=$titleId; baseEventId=[string]$entry.headEventId;
      data=@{ id=$titleId; color=$color } } | Out-Null
    $updatedIds += $titleId
  }
  return @{ updatedIds=$updatedIds }
}

function Remove-LanguageOption($request) {
  if (-not $request.id -or -not $request.baseEventId) { throw 'BAD_REQUEST:id and baseEventId are required' }
  return (Save-Record @{ entity='LanguageOption'; memberId=$request.memberId; baseEventId=$request.baseEventId;
    data=@{ id=$request.id; active=$false; deletedAt=[DateTime]::UtcNow.ToString('o') } } -DeleteLanguageOption)
}

function Save-RecordCore($request, [switch]$DeleteLanguageOption) {
  $entity = [string]$request.entity
  if (-not $script:StoreSchema.entities.ContainsKey($entity)) { throw 'BAD_REQUEST:Unknown entity' }
  if ($entity -in @('WeeklySubmission', 'WeeklyIndirectSubmission')) {
    throw 'BAD_REQUEST:Use the weekly submission endpoint to create a submitted version'
  }
  # What a row measured on a day is recorded by the app when the row or a daily record is saved (constraint language-row-day).
  if ($entity -eq 'LanguageRowDay') { throw 'BAD_REQUEST:The values of a day are recorded with the row and cannot be saved by themselves' }
  if (-not $request.data -or $request.data -isnot [System.Collections.IDictionary]) { throw 'BAD_REQUEST:data object is required' }
  $state = Get-StoreState
  $memberId = [string]$request.memberId
  if ($entity -ne 'Member' -and (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId])) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  # A member whose role is "view only" changes nothing but their own settings (constraint member-role).
  Assert-CanWrite $state $memberId $entity
  # The language options and the rates are kept by the administrators (constraint member-admin).
  Assert-MasterData $state $memberId $entity
  $patch = $request.data
  if ($entity -eq 'RateVersion' -and -not $patch.ContainsKey('amountPerHour')) { throw 'BAD_REQUEST:Invalid amountPerHour' }
  $id = if ($patch.id) { [string]$patch.id } else { [guid]::NewGuid().ToString() }
  if ($id -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
    throw 'BAD_REQUEST:id must be a UUID'
  }
  if ($state.deleted.ContainsKey("$entity|$id")) { throw 'CONFLICT:Record was deleted' }
  $current = if ($state.records[$entity]) { $state.records[$entity][$id] } else { $null }
  if ($current -and $entity -in $script:BudgetEntities) { throw 'BAD_REQUEST:Rates and budget revisions are immutable' }
  if ($current -and $entity -eq 'SummaryReportVersion') { throw 'BAD_REQUEST:A finalized version cannot be changed' }
  # A report the member does not read tells nothing of itself, not even in the answer to two saves
  # that clash, which carries the record (constraint report-visibility).
  if ($current -and $entity -in @('SummaryReport', 'ReportBlock')) { Assert-ReportReadable $state $entity $current $memberId }
  $staleBase = $null
  if ($current) {
    if (-not $request.baseEventId) { throw 'CONFLICT:Stale baseEventId' }
    if ($request.baseEventId -ne $current.headEventId) {
      # Someone else saved this record after the client read it. The save still goes through
      # when it can be combined with the newer version field by field.
      foreach ($version in @($state.history["$entity|$id"])) {
        if ($version.eventId -eq $request.baseEventId) { $staleBase = $version; break }
      }
      if ($null -eq $staleBase -and $state.partial) {
        # The client read the record before the picture this PC started with was made.
        Complete-StateHistory $state
        foreach ($version in @($state.history["$entity|$id"])) {
          if ($version.eventId -eq $request.baseEventId) { $staleBase = $version; break }
        }
      }
      if ($null -eq $staleBase -or $current.conflict) { throw 'CONFLICT:Stale baseEventId' }
    }
    $record = ConvertTo-Plain $current.record
  } else {
    if ($request.baseEventId) { throw 'CONFLICT:Record does not exist' }
    $record = @{}
    foreach ($definition in $script:StoreSchema.entities[$entity].fields) {
      $record[$definition.key] = Get-DefaultValue ([string]$definition.type)
    }
  }
  $known = @($script:StoreSchema.entities[$entity].fields | ForEach-Object key)
  $types = @{}
  foreach ($definition in $script:StoreSchema.entities[$entity].fields) { $types[[string]$definition.key] = [string]$definition.type }
  $derivedFields = @($script:StoreDerivedFields[$entity])
  $ownFields = @()
  $clashes = @()
  foreach ($key in $patch.Keys) {
    if ($entity -eq 'LanguageRow' -and $key -in $script:StoreRetiredLanguageFields) { continue }
    if ($entity -eq 'LanguageRow' -and $key -eq 'budget') {
      if ($patch[$key] -ne $current.record.budget) { throw 'BAD_REQUEST:Legacy budget is read-only' }
      continue
    }
    if ($key -eq 'deletedAt' -and $script:StoreHierarchy.ContainsKey($entity)) {
      # Schema v2 constraint hierarchy-delete: a row is deleted together with the rows below it.
      if ($patch[$key]) { throw 'BAD_REQUEST:Use the delete endpoint to delete a record' }
      continue
    }
    if ($key -notin $known) { throw "BAD_REQUEST:Unknown field $key" }
    $value = ConvertTo-Plain $patch[$key]
    $type = [string]$types[[string]$key]
    if ($value -is [string] -and $value -eq '' -and $type.EndsWith('?') -and $type -ne 'string?') { $value = $null }
    Assert-SchemaValue ([string]$key) $type $value
    if ($null -ne $staleBase -and $key -ne 'id') {
      # Only what this client really changed is applied; the rest of its copy is out of date.
      if ($key -in $derivedFields) { continue }
      if (Test-SameValue $value ($staleBase.record[$key])) { continue }
      $ownFields += [string]$key
      $theirs = $current.record[$key]
      if (-not (Test-SameValue $theirs ($staleBase.record[$key])) -and -not (Test-SameValue $value $theirs)) {
        $clashes += ,@{ key=[string]$key; yours=$value; theirs=$theirs; theirsActorMemberId=$null; theirsOccurredAt=$null }
      }
    }
    $record[$key] = $value
  }
  $theirFields = @()
  if ($null -ne $staleBase) {
    foreach ($key in @($current.record.Keys)) {
      if ($key -in $script:StoreBookkeepingFields -or $key -in $derivedFields) { continue }
      if (-not (Test-SameValue ($current.record[$key]) ($staleBase.record[$key]))) { $theirFields += [string]$key }
    }
  }
  if ($clashes.Count -gt 0) {
    # Both sides changed the same field. Nothing is saved; the reply carries both values, and who
    # made the other change, so that the person saving can choose.
    # The reply tells no more than reading does (constraint save-conflict-answer): it carries the
    # record as the member reads it. A record that is kept from the member, or a clashing field
    # that is, gets a refusal in its place, so a copy from before a title became confidential
    # opens nothing.
    $shown = Get-RecordAsRead $state $entity $id $memberId
    $kept = ($null -eq $shown)
    foreach ($clash in $clashes) {
      if (-not $kept -and -not (Test-SameValue ($shown.record[$clash.key]) ($clash.theirs))) { $kept = $true }
    }
    if ($kept) {
      if ($null -eq $shown -and $current.titleId) { throw 'BAD_REQUEST:Selected member cannot edit this title' }
      throw 'BAD_REQUEST:Selected member cannot read this record'
    }
    $byId = @{}
    foreach ($version in @($state.history["$entity|$id"])) { $byId[[string]$version.eventId] = $version }
    $seenByClient = Get-AncestorIds $byId ([string]$staleBase.eventId)
    [void]$seenByClient.Add([string]$staleBase.eventId)
    foreach ($clash in $clashes) {
      # The earliest version the client had not seen that already holds the other value.
      $author = $null
      foreach ($version in @($byId.Values)) {
        if ($seenByClient.Contains([string]$version.eventId)) { continue }
        if (-not (Test-SameValue ($version.record[$clash.key]) ($clash.theirs))) { continue }
        if ($null -eq $author -or
            [string]::CompareOrdinal([string]$version.occurredAt, [string]$author.occurredAt) -lt 0) { $author = $version }
      }
      if ($null -ne $author) {
        $clash.theirsActorMemberId = $author.actorMemberId
        $clash.theirsOccurredAt = $author.occurredAt
      }
    }
    $detail = @{ entity=$entity; recordId=$id; headEventId=$current.headEventId; record=$shown.record;
      fields=$clashes; ownFields=$ownFields; theirFields=$theirFields }
    $failure = New-Object System.InvalidOperationException 'CONFLICT:Fields were changed by another save'
    $failure.Data['conflict'] = [string](ConvertTo-Json -InputObject $detail -Depth 100 -Compress)
    throw $failure
  }
  if ($null -ne $staleBase) { Update-CombinedRecord $entity $record }
  $record.id = $id
  $now = [DateTime]::UtcNow.ToString('o')
  if (-not $current) {
    if ($record.ContainsKey('createdAt')) { $record.createdAt = $now }
    if ($record.ContainsKey('createdByMemberId')) { $record.createdByMemberId = if ($memberId) { $memberId } else { $id } }
  }
  if ($record.ContainsKey('updatedAt')) { $record.updatedAt = $now }
  if ($record.ContainsKey('updatedByMemberId')) { $record.updatedByMemberId = if ($memberId) { $memberId } else { $id } }
  if ($entity -eq 'Member' -and -not $current -and -not $patch.ContainsKey('active')) { $record.active = $true }
  if ($entity -eq 'Member' -and [string]::IsNullOrWhiteSpace([string]$record.displayName)) { throw 'BAD_REQUEST:displayName is required' }
  if ($entity -in @('Title', 'Version', 'Task')) {
    if ($record.name -isnot [string] -or [string]::IsNullOrWhiteSpace($record.name)) { throw 'BAD_REQUEST:name is required' }
  }
  if ($entity -in @('Version', 'Task', 'LanguageRow')) {
    # Schema v2 constraint schedule-date-order, checked by a save that changes one of the dates.
    foreach ($pair in @(@('startDate', 'dueDate'), @('actualStartDate', 'actualEndDate'))) {
      if (-not $patch.ContainsKey($pair[0]) -and -not $patch.ContainsKey($pair[1])) { continue }
      $from = $record[$pair[0]]
      $to = $record[$pair[1]]
      if ($from -is [string] -and $from -and $to -is [string] -and $to -and [string]::CompareOrdinal($from, $to) -gt 0) {
        throw "BAD_REQUEST:$($pair[0]) must not be after $($pair[1])"
      }
    }
  }
  if ($entity -eq 'LanguageOption') {
    if ($current.record.deletedAt) { throw 'CONFLICT:Language option was deleted' }
    if ($record.deletedAt) {
      if (-not $DeleteLanguageOption) { throw 'BAD_REQUEST:Use the language option deletion endpoint' }
      foreach ($entry in $state.records.LanguageRow.Values) {
        if ($entry.record.languageOptionId -eq $id) { throw 'CONFLICT:Language option is in use' }
      }
    }
    if ($record.label -isnot [string] -or [string]::IsNullOrWhiteSpace($record.label)) {
      throw 'BAD_REQUEST:label is required'
    }
    $record.label = $record.label.Trim()
    $labelKey = $record.label.Normalize([Text.NormalizationForm]::FormKC).Trim()
    $comparison = [StringComparison]::OrdinalIgnoreCase
    $previousKey = ([string]$current.record.label).Normalize([Text.NormalizationForm]::FormKC).Trim()
    if (-not [string]::Equals($labelKey, $previousKey, $comparison) -and $state.records.LanguageOption) {
      foreach ($entry in $state.records.LanguageOption.Values) {
        $existingKey = ([string]$entry.record.label).Normalize([Text.NormalizationForm]::FormKC).Trim()
        if (-not $entry.record.deletedAt -and $entry.record.id -ne $id -and [string]::Equals($labelKey, $existingKey, $comparison)) {
          throw 'CONFLICT:Language label already exists'
        }
      }
    }
  }
  if ($entity -eq 'LanguageRow') {
    $optionId = $record.languageOptionId
    if ($optionId -isnot [string] -or -not $optionId -or -not $state.records.LanguageOption -or
        -not $state.records.LanguageOption[$optionId] -or $state.records.LanguageOption[$optionId].record.deletedAt) {
      throw 'BAD_REQUEST:An existing languageOptionId is required'
    }
    $languageOption = $state.records.LanguageOption[$optionId].record
    if ((-not $current -or $current.record.languageOptionId -ne $optionId) -and $languageOption.active -ne $true) {
      throw 'BAD_REQUEST:Select an active language option'
    }
    $record.languageOptionId = $languageOption.id
    # Schema v2 constraint actual-hours-adjustment: whole minutes either way, 10,000 hours at most.
    $adjustment = $record.actualMinutesAdjustment
    if ($null -eq $adjustment) { $record.actualMinutesAdjustment = 0 }
    elseif ($adjustment -ne [math]::Truncate([double]$adjustment) -or [math]::Abs([double]$adjustment) -gt 600000) {
      throw 'BAD_REQUEST:Invalid value for actualMinutesAdjustment (number)'
    }
  }
  if ($entity -eq 'DailyMailTemplate') {
    # Schema v2 constraint daily-mail-template: a template is shared (no owner; the administrators'
    # to change) or a member's own, and stays what it was made as.
    if ($current -and $current.record.deletedAt) { throw 'CONFLICT:This template was deleted' }
    $owner = if ($current) { [string]$current.record.ownerMemberId } else { [string]$record.ownerMemberId }
    if ($owner) {
      if ($owner -ne $memberId) { throw 'BAD_REQUEST:A template of a member is changed by that member only' }
      $record.ownerMemberId = $state.records.Member[$memberId].record.id
    } else {
      $record.ownerMemberId = $null
      if ((Test-AnyAdmin $state) -and -not (Test-MemberAdmin $state $memberId)) {
        throw 'BAD_REQUEST:Only an administrator can change a shared template'
      }
    }
    if ($record.name -isnot [string] -or -not $record.name.Trim() -or $record.name.Trim().Length -gt 80) {
      throw 'BAD_REQUEST:A template needs a name of 1 to 80 characters'
    }
    $record.name = $record.name.Trim()
    if ($record.body -isnot [string] -or -not $record.body.Trim() -or $record.body.Length -gt 20000) {
      throw 'BAD_REQUEST:A template needs a body of 1 to 20000 characters'
    }
    if (-not $record.deletedAt) { $record.deletedAt = $null }
  }
  if ($entity -eq 'MemberPreference') {
    # Schema v2 constraint member-preference: one record for each member, written by that member only.
    if ($current) { $record.memberId = $current.record.memberId }
    if (-not $record.memberId -or [string]$record.memberId -ne $memberId) {
      throw 'BAD_REQUEST:Only the member can change their own settings'
    }
    $record.memberId = $state.records.Member[$memberId].record.id
    if (-not $current -and $state.records.MemberPreference) {
      foreach ($entry in $state.records.MemberPreference.Values) {
        if ([string]$entry.record.memberId -eq $memberId) { throw 'CONFLICT:Settings of this member already exist' }
      }
    }
    # The colour of the member's icon, the theme, and how the pages are shown.
    if (-not $record.avatarColor) { $record.avatarColor = $null }
    elseif ($record.avatarColor -cnotin @('purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink')) {
      throw 'BAD_REQUEST:avatarColor is not one of the colours'
    }
    # The themes: light, dark, as the PC is set, and (2026-11-20) the blue and yellow one.
    if (-not $record.theme) { $record.theme = $null }
    elseif ($record.theme -cnotin @('light', 'dark', 'system', 'capcom')) { throw 'BAD_REQUEST:theme is light, dark, system or capcom' }
    if ($null -ne $record.viewSettings) {
      $view = $record.viewSettings
      if ($view -isnot [System.Collections.IDictionary]) { throw 'BAD_REQUEST:viewSettings is not a set of view choices' }
      $kept = @{}
      foreach ($key in @($view.Keys)) {
        if ($key -cnotin @('overviewColumns', 'hiddenCustomColumns', 'cardChart', 'weeklyColumns')) {
          throw 'BAD_REQUEST:viewSettings is not a set of view choices'
        }
        if ($key -eq 'cardChart') {
          if ($view[$key] -cnotin @('pies', 'bars')) { throw 'BAD_REQUEST:viewSettings is not a set of view choices' }
          $kept[$key] = [string]$view[$key]
          continue
        }
        # A list of column keys: short strings, and not more of them than any page has columns.
        # An empty list stays a list. Until 2026-11-20 it was written to the file as an empty
        # table ({}), and the member's settings could then not be saved again (the theme, the
        # colour of the icon): such a table is read as the empty list it was.
        $given = $view[$key]
        if ($given -is [System.Collections.IDictionary] -and $given.Count -eq 0) { $given = $null }
        $names = @()
        if ($null -ne $given) { $names = @($given) }
        if ($names.Count -gt 300) { throw 'BAD_REQUEST:viewSettings is not a set of view choices' }
        foreach ($name in $names) {
          if ($name -isnot [string] -or $name.Length -lt 1 -or $name.Length -gt 100) {
            throw 'BAD_REQUEST:viewSettings is not a set of view choices'
          }
        }
        $kept[$key] = $names
      }
      $record.viewSettings = if ($kept.Count) { $kept } else { $null }
    }
  }
  if ($entity -eq 'Member') {
    # Schema v2 constraints member-login and member-role: the login name, and the role that isAdmin follows.
    Set-MemberAccountFields $state $record $(if ($current) { $current.record } else { $null }) $patch ([string]$id)
    # Schema v2 constraint member-windows-user. The name is kept as typed without the spaces
    # around it, is compared without regard to case, and belongs to one member at most.
    $windowsName = ([string]$record.windowsUserName).Trim()
    if ($windowsName.Length -gt 120) { throw 'BAD_REQUEST:windowsUserName is limited to 120 characters' }
    if ($windowsName) {
      if ($state.records.Member) {
        foreach ($entry in $state.records.Member.Values) {
          if ([string]$entry.record.id -ne [string]$id -and
              [string]::Equals(([string]$entry.record.windowsUserName).Trim(), $windowsName, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'BAD_REQUEST:This Windows user name belongs to another member'
          }
        }
      }
      $record.windowsUserName = $windowsName
    } else { $record.windowsUserName = $null }
    # Schema v2 constraint member-admin. Records saved before these fields existed count as "not set".
    $wasAdmin = [bool]($current -and $current.record.isAdmin -eq $true)
    $couldView = [bool]($current -and $current.record.canViewConfidential -eq $true)
    $record.isAdmin = ($record.isAdmin -eq $true)
    $record.canViewConfidential = ($record.canViewConfidential -eq $true)
    $viewChanged = $record.canViewConfidential -ne $couldView
    if (($record.isAdmin -ne $wasAdmin -or $viewChanged) -and -not (Test-MemberAdmin $state $memberId)) {
      $anyAdmin = $false
      $actorKnown = [bool]($memberId -and $state.records.Member -and $state.records.Member[$memberId])
      if ($state.records.Member) {
        foreach ($entry in $state.records.Member.Values) { if ($entry.record.isAdmin -eq $true) { $anyAdmin = $true; break } }
      }
      # While the workspace has no administrator, any registered member may appoint one.
      if ($anyAdmin -or $viewChanged -or -not $actorKnown) {
        throw 'BAD_REQUEST:Only an administrator can change member permissions'
      }
    }
    # Once the workspace has an administrator, members are added, stopped and linked to Windows users by administrators only.
    $record.active = ($record.active -ne $false)
    Assert-MemberManagement $state $record $(if ($current) { $current.record } else { $null }) $memberId
  }
  if ($entity -eq 'WorkspaceSetting') { Assert-WorkspaceSettingRecord $state $record $current $memberId }
  if ($entity -eq 'MemberCredential') { Assert-MemberCredentialRecord $state $record $current }
  # Schema v2 constraint data-import: the saved ways of reading a file, and the record of each import.
  if ($entity -eq 'ImportRun') { Assert-ImportRunRecord $current }
  # Schema v2 constraint hierarchy-archive. Rows come out of the archive from the top: while a
  # row above this one is archived, taking this one out would change nothing on any screen.
  if ($script:StoreHierarchy.ContainsKey($entity) -and $current -and $current.record.archivedAt -and -not $record.archivedAt) {
    $aboveEntity = $script:StoreHierarchy[$entity].parent
    if ($aboveEntity -and $state.records[$aboveEntity]) {
      $above = $state.records[$aboveEntity][[string]$record[$script:StoreHierarchy[$entity].parentKey]]
      if ($above -and (Test-HierarchyArchived $state $aboveEntity $above)) {
        throw 'BAD_REQUEST:Restore the archived record above this one first'
      }
    }
  }
  if ($entity -eq 'Title') {
    # Schema v2 constraint title-visibility. A title saved before the field existed is public.
    if ($record.visibility -cnotin @('public', 'confidential')) { $record.visibility = 'public' }
    $visibilityBefore = if ($current -and $current.record.visibility -eq 'confidential') { 'confidential' } else { 'public' }
    if ($record.visibility -ne $visibilityBefore -and -not (Test-MemberAdmin $state $memberId)) {
      throw 'BAD_REQUEST:Only an administrator can change the visibility of a title'
    }
    if ($record.visibility -ne $visibilityBefore) { Assert-AdminAction $state $memberId }
    # Schema v2 constraint title-color. A new title takes the colour that the fewest titles have,
    # so that titles differ for as long as there are colours left. A title without one counts as purple.
    $palette = @('purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink')
    if ($patch.ContainsKey('color') -and $record.color -and $record.color -cnotin $palette) {
      throw 'BAD_REQUEST:Invalid value for color (string?)'
    }
    if (-not $current -and -not $record.color) {
      $used = @{}
      foreach ($name in $palette) { $used[$name] = 0 }
      if ($state.records.Title) {
        foreach ($entry in $state.records.Title.Values) {
          $name = if ($entry.record.color -cin $palette) { [string]$entry.record.color } else { 'purple' }
          $used[$name]++
        }
      }
      $record.color = $palette[0]
      foreach ($name in $palette) { if ($used[$name] -lt $used[[string]$record.color]) { $record.color = $name } }
    }
  }
  if ($entity -eq 'DailyWorkEntry') {
    # Schema v2 constraint daily-work-void: a cancelled record stays as it was cancelled.
    if ($current -and $current.record.voidedAt) { throw 'BAD_REQUEST:Cancelled daily work cannot be changed' }
    Assert-DailyWorkEntry $record
    if ($record.voidedAt -and -not $record.voidedByMemberId) { $record.voidedByMemberId = $memberId }
    # Schema v2 constraint daily-work-submit
    if (-not $record.voidedAt -and $patch.ContainsKey('status') -and $record.status -eq 'submitted') {
      # Hours that an import brings without a text are recorded without one (constraint data-import).
      if (-not $script:ImportOrigin -and [string]::IsNullOrWhiteSpace([string]$record.completedToday)) {
        throw 'BAD_REQUEST:completedToday is required to submit daily work'
      }
      $record.submittedAt = $now
    }
  }
  if ($entity -eq 'WeeklyNote') {
    Get-WeekStartDate $record.weekStartDate | Out-Null
    if ($record.text -isnot [string]) { throw 'BAD_REQUEST:WeeklyNote text must be a string' }
    if ($current -and ($record.weekStartDate -ne $current.record.weekStartDate -or $record.taskId -ne $current.record.taskId)) {
      throw 'BAD_REQUEST:WeeklyNote week and task cannot change'
    }
  }

  $titleId = Get-RecordTitleId $entity $record $request $state
  if ($entity -in @('Version', 'Task', 'LanguageRow', 'WeeklyNote', 'TitleRateAssignment', 'BudgetRevision',
      'CustomDateColumn', 'CustomDateValue')) {
    if ($request.titleId -and $request.titleId -ne $titleId) {
      throw 'BAD_REQUEST:Cross-title reference: titleId does not match the parent'
    }
    if ($current -and $current.titleId -ne $titleId) { throw 'BAD_REQUEST:Cross-title moves are not allowed' }
  }
  if ($entity -eq 'DailyWorkEntry') {
    if ($titleId -and (($request.titleId -and $request.titleId -ne $titleId) -or
        ($record.titleId -and $record.titleId -ne $titleId))) {
      throw 'BAD_REQUEST:Cross-title reference: titleId does not match the language row'
    }
    if ($current -and $current.titleId -ne $titleId) { throw 'BAD_REQUEST:Cross-title moves are not allowed' }
    # Schema v2 constraint daily-work-owner. An import by an administrator records the work of
    # the member the file names (constraint data-import).
    if (-not $script:ImportOrigin -and
        ($record.memberMemberId -ne $memberId -or ($current -and $current.record.memberMemberId -ne $memberId))) {
      throw 'BAD_REQUEST:Daily work can only be recorded and changed by its own member'
    }
    if (-not $titleId) { $record.languageRowId = $null }
  }
  if ($titleId -and ($entity -ne 'Title' -or $current)) {
    if (-not $state.records.Title -or -not $state.records.Title[$titleId]) { throw 'BAD_REQUEST:Unknown titleId' }
    $titleId = [string]$state.records.Title[$titleId].record.id
    $editable = Get-VisibleTitleIds $state $memberId 'edit'
    if (-not $editable.Contains($titleId)) { throw 'BAD_REQUEST:Selected member cannot edit this title' }
  }
  if ($entity -in @('Version', 'DailyWorkEntry')) { $record.titleId = $titleId }
  # Schema v2 constraint daily-work-current-values: what a daily record of direct work keeps of its row.
  $dailyIntent = $null
  if ($entity -eq 'DailyWorkEntry' -and $titleId -and -not $record.voidedAt) {
    $dailyIntent = Set-DailyWorkValues $state $record $(if ($current) { $current.record } else { $null })
  }
  if ($entity -eq 'WeeklyNote') {
    foreach ($entry in $state.records.WeeklyNote.Values) {
      if ($entry.titleId -eq $titleId -and $entry.record.id -ne $id -and
          $entry.record.weekStartDate -eq $record.weekStartDate -and $entry.record.taskId -eq $record.taskId) {
        throw 'CONFLICT:A note for this task and week already exists. Reload the weekly draft.'
      }
    }
  }
  if ($entity -eq 'SummaryReport') { Assert-SummaryReportRecord $state $record $current $memberId }
  if ($entity -eq 'SummaryReportVersion') { Assert-SummaryReportVersionRecord $state $record $memberId }
  if ($entity -eq 'ReportBlock') {
    $placed =[bool]$current -or ($patch.ContainsKey('position') -and $null -ne $patch.position)
    Assert-ReportBlockRecord $state $record $current $memberId $placed
  }
  if ($entity -eq 'CustomDateColumn') {
    # Schema v2 constraint custom-date-column
    if ($current -and $current.record.deletedAt) { throw 'CONFLICT:Custom column was deleted' }
    if ($record.name -isnot [string] -or [string]::IsNullOrWhiteSpace($record.name) -or $record.name.Trim().Length -gt 40) {
      throw 'BAD_REQUEST:name is required'
    }
    $record.name = $record.name.Trim()
    $mark = ([string]$record.mark).Trim()
    # Without a mark of its own the column is marked by the first character of its name.
    if (-not $mark) { $mark = [Globalization.StringInfo]::GetNextTextElement($record.name) }
    if ((New-Object Globalization.StringInfo $mark).LengthInTextElements -gt 2) {
      throw 'BAD_REQUEST:mark must be one or two characters'
    }
    $record.mark = $mark
    # A column for every title is the administrators' to keep; while there is none, anyone's.
    if (-not $titleId) {
      $record.titleId = $null
      if ((Test-AnyAdmin $state) -and -not (Test-MemberAdmin $state $memberId)) {
        throw 'BAD_REQUEST:Only an administrator can change a column for every title'
      }
    }
    # What the column holds stays what it was made for; each kind keeps the settings it has a use for.
    $columnType = Get-CustomColumnType $record
    if ($current -and $columnType -ne (Get-CustomColumnType $current.record)) {
      throw 'BAD_REQUEST:The kind of a custom column cannot change'
    }
    $record.valueType = $columnType
    $record.showOnGantt = ($columnType -eq 'date' -and $record.showOnGantt -eq $true)
    $record.sumRows = ($columnType -eq 'number' -and $record.sumRows -eq $true)
    $record.options = @(if ($columnType -eq 'choice') { Get-CheckedColumnOptions $record.options })
    if (-not $record.deletedAt -and $state.records.CustomDateColumn) {
      $nameKey = Get-CustomNameKey $record.name
      # A name that a column for every title has is not given to a column of one title; a column
      # that had the name first keeps it.
      $named = -not $current -or (Get-CustomNameKey $current.record.name) -ne $nameKey
      foreach ($entry in $state.records.CustomDateColumn.Values) {
        if ($entry.record.id -eq $id -or $entry.record.deletedAt -or (Get-CustomNameKey $entry.record.name) -ne $nameKey) { continue }
        if ([string]$entry.titleId -eq [string]$titleId) { throw 'CONFLICT:A custom column of this name already exists' }
        if (-not $entry.titleId -and $named) { throw 'CONFLICT:A column for every title already has this name' }
      }
    }
  }
  if ($entity -eq 'CustomDateValue') {
    # Schema v2 constraint custom-date-value
    $column = $state.records.CustomDateColumn[[string]$record.columnId]
    if ($column.record.deletedAt) { throw 'CONFLICT:Custom column was deleted' }
    Set-CheckedCustomValue $column.record $record $(if ($current) { $current.record } else { $null })
    $rowEntity = [string]$record.rowEntity
    $row = $null
    if ($record.rowId -is [string] -and $record.rowId -and $state.records[$rowEntity]) { $row = $state.records[$rowEntity][$record.rowId] }
    if ($null -eq $row) { throw 'BAD_REQUEST:An existing rowId is required' }
    if ($row.titleId -ne $titleId) { throw 'BAD_REQUEST:Cross-title reference is not allowed' }
    $record.rowId = [string]$row.record.id
    if ($current -and ($record.columnId -ne $current.record.columnId -or $rowEntity -ne $current.record.rowEntity -or
        $record.rowId -ne $current.record.rowId)) {
      throw 'BAD_REQUEST:The column and row of a custom date cannot change'
    }
    if (Test-HierarchyArchived $state $rowEntity $row) { throw 'BAD_REQUEST:An archived record cannot be changed' }
    foreach ($entry in $state.records.CustomDateValue.Values) {
      if ($entry.record.id -ne $id -and $entry.record.columnId -eq $record.columnId -and $entry.record.rowId -eq $record.rowId) {
        throw 'CONFLICT:A date for this row and column already exists. Reload the overview.'
      }
    }
  }
  foreach ($definition in $script:StoreSchema.entities[$entity].fields) {
    $reference = [string]$definition.refId
    if ($reference -notmatch '^([A-Za-z]+)\.id$') { continue }
    $targetEntity = $Matches[1]
    $value = $record[$definition.key]
    if ($null -eq $value -or $value -eq '') { continue }
    foreach ($referenceId in @($value)) {
      if ($targetEntity -eq $entity -and $referenceId -eq $id) { continue }
      if (-not $state.records[$targetEntity] -or -not $state.records[$targetEntity][[string]$referenceId]) {
        throw "BAD_REQUEST:Unknown $reference for $($definition.key)"
      }
      $referencedTitle = $state.records[$targetEntity][[string]$referenceId].titleId
      # The report of a title is kept with its title and may cover other titles beside it (constraint
      # title-report-scope); who reads it sees every one of them (cross-title-report-visibility).
      if ($entity -eq 'SummaryReport' -and $definition.key -eq 'sourceTitleIds') { continue }
      if ($titleId -and $referencedTitle -and $referencedTitle -ne $titleId) {
        throw 'BAD_REQUEST:Cross-title reference is not allowed'
      }
    }
  }
  if ($entity -in $script:BudgetEntities) { Set-BudgetRecord $entity $record $state $titleId }

  if ($entity -eq 'Title' -and -not $current) {
    $folder = Get-TitleRecordsPath $id
    [IO.Directory]::CreateDirectory((Join-Path $folder 'operations')) | Out-Null
    $manifestPath = Join-Path $folder 'manifest.json'
    if (-not [IO.File]::Exists($manifestPath)) {
      Write-NewJsonFile $manifestPath @{ titleId=$id; templateVersion=$script:StoreSchema.folderTemplate.version;
        initializedAt=$now }
    }
  }
  $operationDir = if ($titleId) { Join-Path (Get-TitleRecordsPath $titleId) 'operations' }
    else { Join-Path $script:StoreRoot 'shared/operations' }
  if (-not [IO.Directory]::Exists($operationDir)) { throw 'BAD_REQUEST:Operation folder missing' }
  # A save always builds on the newest version. When the record has several newest versions,
  # the save replaces all of them.
  $parentId = ''
  $supersedes = @()
  if ($current) {
    $parentId = [string]$current.headEventId
    if ($current.headEventIds) { $supersedes = @($current.headEventIds) }
  }
  $headId = Add-Operation $operationDir $entity $id $record $parentId $memberId -PublishAtomically:($entity -in (@('LanguageOption', 'LanguageRow') + $script:BudgetEntities)) -AlsoSupersedes $supersedes
  $saved = @{ record=$record; headEventId=$headId; titleId=$titleId }
  if ($entity -eq 'DailyWorkEntry' -and $titleId) {
    # The daily record itself is already saved; values that could not be copied are reported, not thrown.
    try {
      $sync = Sync-AfterDailyWork $state $record $dailyIntent $memberId $operationDir $now
      $saved.updatedLanguageRowIds = @($sync.rows)
      $saved.updatedDailyWorkIds = @($sync.daily)
    } catch {
      $saved.updatedLanguageRowIds = @()
      $saved.updatedDailyWorkIds = @()
      $saved.valueSyncFailed = $true
    }
  }
  # Schema v2 constraint language-row-day: what changed of the values of a language row is also
  # recorded for the day it is of - today for the row itself, the work date for a daily record.
  # The row or the daily record is already saved; a day that could not be recorded is reported, not thrown.
  if ($entity -eq 'LanguageRow' -or ($entity -eq 'DailyWorkEntry' -and $titleId -and -not $record.voidedAt)) {
    try {
      if ($entity -eq 'LanguageRow') {
        $rowBefore = $null
        if ($current) { $rowBefore = $current.record }
        Sync-LanguageRowDay $state $rowBefore $record $memberId $operationDir $now | Out-Null
      } else { Sync-DailyWorkDay $state $record $memberId $operationDir $now | Out-Null }
    } catch { $saved.dayRecordFailed = $true }
  }
  # Tells the screen which fields came from the newer version this save was combined with.
  if ($null -ne $staleBase) { $saved.mergedFields = $theirFields }
  return $saved
}

# Writes one operation that changes several records, so that all of them are saved or none.
function Add-OperationSet([string]$directory, $changes, [string]$actorMemberId) {
  if ($script:StoreBatch) {
    $operationId = ''
    foreach ($change in @($changes)) {
      $operationId = Add-StoreBatchChange $directory ([string]$change.entity) ([string]$change.recordId) $change.data @($change.baseEventIds) $actorMemberId
    }
    return $operationId
  }
  $operationId = [guid]::NewGuid().ToString()
  Write-OperationSet $directory $operationId $changes $actorMemberId
  return $operationId
}

function Write-OperationSet([string]$directory, [string]$operationId, $changes, [string]$actorMemberId) {
  $operation = @{ schemaVersion=2; operationId=$operationId; actorMemberId=$actorMemberId;
    occurredAt=[DateTime]::UtcNow.ToString('o'); changes=@($changes) }
  if ($script:ImportOrigin) { $operation['origin'] = 'import' }
  $file = Join-Path $directory ("op-$operationId.json")
  $pending = Join-Path $directory ".pending-$operationId.tmp"
  $check = $null
  $written = ''
  try {
    Write-NewJsonFile $pending $operation
    $written = [IO.File]::ReadAllText($pending, $script:StoreUtf8)
    $check = ConvertFrom-StoreJson $written
    if ($check.operationId -ne $operationId -or @($check.changes).Count -ne @($changes).Count) {
      throw 'Saved operation differs from source'
    }
    [IO.File]::Move($pending, $file)
  } catch {
    # What is in the folder now is not known: the next reading of the state lists the files.
    $script:StoreStateStale = $true
    throw
  } finally {
    if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
  }
  Add-OwnOperationFile $file $check $written
}

# ---- many saves written as a few files ----------------------------------------------------------
# An import saves thousands of records. Written one file each, every save makes the list of the
# operation files a new one, and the state is put together again from all of them before the next
# line: the time grows with the square of the lines (measured 2026-11-19: 500 lines took 38 s on a
# local disk, 750 lines a quarter of an hour on a network share). While a batch is open the saves
# run as always - the same checks, the same records - but instead of writing a file each one is
# kept for the file of its folder and put into the state the batch holds, so the next save sees
# it. Closing the batch writes the files: one for each folder (the shared one, and one for each
# title), cut into several when it holds more records than a file is read back with (the JSON
# reader of Windows PowerShell stops at 2 MB). A batch that is given up writes nothing.
$script:StoreBatch = $null
$script:StoreBatchFileChanges = 300

function Start-StoreBatch {
  if ($script:StoreBatch) { throw 'A batch of saves is already open' }
  # The batch works on a state of its own: the tables are copied, what they hold is shared. The
  # state that is kept stays what the files say, and takes the files of the batch in when they
  # are written (Add-OwnOperationFile). Dropping it after every batch instead meant putting
  # everything together again from all the files for each part of an import (2026-11-21).
  $kept = Get-StoreState
  $records = @{}
  foreach ($entity in @($kept.records.Keys)) { $records[$entity] = $kept.records[$entity].Clone() }
  $state = @{ records=$records; conflicts=@($kept.conflicts); history=$kept.history.Clone(); deleted=$kept.deleted.Clone() }
  if ($kept.partial) {
    # The earlier versions are not here yet (Complete-StateHistory): the batch does without them too.
    $state.partial = $true
    $state.late = [System.Collections.Generic.HashSet[string]]::new([System.Collections.Generic.IEnumerable[string]]$kept.late, [StringComparer]::OrdinalIgnoreCase)
  }
  $script:StoreBatch =@{ state=$state; files=(New-Object System.Collections.ArrayList); open=@{}; changes=@{}; fileOf=@{} }
}

# One save of an open batch: kept for the file of its folder, and put into the state.
function Add-StoreBatchChange([string]$directory, [string]$entity, [string]$recordId, $record, $parents, [string]$actorMemberId) {
  $batch = $script:StoreBatch
  $key = "$entity|$recordId"
  $change = $batch.changes[$key]
  if ($change) {
    # Saved again in the same batch: the file carries the last version of the record, built on
    # what the record was before the batch (the save itself was built on the first one of the batch).
    $file = $batch.fileOf[$key]
    $change.data = $record
  } else {
    $file = $batch.open[$directory]
    if (-not $file -or $file.changes.Count -ge $script:StoreBatchFileChanges) {
      $file = @{ directory=$directory; operationId=[guid]::NewGuid().ToString(); actorMemberId=$actorMemberId;
        changes=(New-Object System.Collections.ArrayList) }
      $batch.open[$directory] = $file
      [void]$batch.files.Add($file)
    }
    $before = @()
    foreach ($parentId in @($parents)) { if ($parentId) { $before += [string]$parentId } }
    $change = @{ entity=$entity; recordId=$recordId; baseEventIds=$before; data=$record }
    [void]$file.changes.Add($change)
    $batch.changes[$key] = $change
    $batch.fileOf[$key] = $file
  }
  # The state as it will be read from the files once they are written (Get-StoreState).
  $state = $batch.state
  $folder = (New-Object System.IO.DirectoryInfo $directory).Parent.Name
  $titleId = $null
  if ($folder -ne 'shared') { $titleId = $folder }
  $origin = ''
  if ($script:ImportOrigin) { $origin = 'import' }
  $version = @{ entity=$entity; recordId=$recordId; eventId=$file.operationId; parents=@($change.baseEventIds);
    record=$record; titleId=$titleId; occurredAt=[DateTime]::UtcNow.ToString('o'); actorMemberId=$actorMemberId; origin=$origin }
  $versions = @()
  foreach ($earlier in @($state.history[$key])) {
    if ($null -ne $earlier -and [string]$earlier.eventId -ne [string]$file.operationId) { $versions += ,$earlier }
  }
  $versions += ,$version
  $state.history[$key] = $versions
  if ($state.partial) { [void]$state.late.Add($key) }
  if (@($state.conflicts).Count -gt 0) {
    $left = @()
    foreach ($conflict in @($state.conflicts)) { if ($conflict.key -ne $key) { $left += ,$conflict } }
    $state.conflicts = $left
  }
  $entry = @{ record=$record; headEventId=$file.operationId; titleId=$titleId }
  # The daily records by their row, where the state has that list (Get-DailyWorkByRow).
  if ($entity -eq 'DailyWorkEntry' -and $state.ContainsKey('dailyWorkByRow')) {
    $earlier = $null
    if ($state.records.DailyWorkEntry) { $earlier = $state.records.DailyWorkEntry[$recordId] }
    if ($earlier -and $earlier.record.languageRowId -and $state.dailyWorkByRow[[string]$earlier.record.languageRowId]) {
      $state.dailyWorkByRow[[string]$earlier.record.languageRowId].Remove($recordId)
    }
    if ($record.languageRowId) {
      if (-not $state.dailyWorkByRow.ContainsKey([string]$record.languageRowId)) { $state.dailyWorkByRow[[string]$record.languageRowId] = @{} }
      $state.dailyWorkByRow[[string]$record.languageRowId][$recordId] = $entry
    }
  }
  if ($script:StoreHierarchy.ContainsKey($entity) -and $record.deletedAt) {
    $state.deleted[$key] = $entry
    if ($state.records.ContainsKey($entity)) { $state.records[$entity].Remove($recordId) }
  } else {
    if (-not $state.records.ContainsKey($entity)) { $state.records[$entity] = @{} }
    $state.records[$entity][$recordId] = $entry
  }
  return [string]$file.operationId
}

# Ends the batch without writing. The state of the batch, which held saves that are in no file,
# goes with it; the state that is kept was never touched by it.
function Stop-StoreBatch {
  $script:StoreBatch = $null
}

# Writes the files of the batch and ends it: the shared folder first, since the records of the
# titles refer to what is kept there. Returns how many files were written.
function Complete-StoreBatch {
  $batch = $script:StoreBatch
  if (-not $batch) { return 0 }
  $written = 0
  try {
    foreach ($shared in @($true, $false)) {
      foreach ($file in @($batch.files)) {
        $isShared = ((New-Object System.IO.DirectoryInfo ([string]$file.directory)).Parent.Name -eq 'shared')
        if ($isShared -ne $shared -or $file.changes.Count -eq 0) { continue }
        Write-OperationSet ([string]$file.directory) ([string]$file.operationId) @($file.changes) ([string]$file.actorMemberId)
        $written++
      }
    }
  } finally { Stop-StoreBatch }
  return $written
}

# Several records changed in one go (Schema v2 constraint bulk-change): what a person does once
# for the rows they chose - the same status, the same owner, the same date. Each change is a
# save of its own, checked like any other save (the rules of its record, who may change it,
# what someone else changed meanwhile), and one that is refused does not hold up the others.
# They are written together, as one file for each folder, so a hundred rows are one trip to the
# data folder and not a hundred. Records that are there are changed this way; a new row of the
# overview is made on its own (it gets its folder). Two kinds of record are made in a set
# (StoreRecordSetNew), because doing the same thing to several rows is one new record for each
# of them: the hourly rate of a title (several titles are given the same rate) and the budget of
# a language row (the first budgets of several rows are confirmed).
# Answers one result for each save, in their order: ok with the record and its newest version,
# or not ok with the status and the reason a single save would have been refused with.
$script:StoreRecordSetLimit = 2000
$script:StoreRecordSetNew = @('TitleRateAssignment', 'BudgetRevision')
function Save-RecordSet($request) {
  $request = ConvertTo-Plain $request
  $memberId = [string]$request.memberId
  $saves = @(if ($null -ne $request.saves) { $request.saves })
  if ($saves.Count -lt 1 -or $saves.Count -gt $script:StoreRecordSetLimit) {
    throw "BAD_REQUEST:A set of saves holds 1 to $($script:StoreRecordSetLimit) saves"
  }
  $results = New-Object System.Collections.ArrayList
  $done = 0
  Start-StoreBatch
  try {
    foreach ($save in $saves) {
      try {
        if ($save -isnot [System.Collections.IDictionary] -or -not $save.entity -or $save.data -isnot [System.Collections.IDictionary]) {
          throw 'BAD_REQUEST:A save names its entity and its data'
        }
        $one = @{ entity=[string]$save.entity; memberId=$memberId; data=$save.data }
        if ($save.baseEventId -and $save.data.id) { $one.baseEventId = [string]$save.baseEventId }
        elseif ($save.baseEventId -or $save.data.id -or [string]$save.entity -cnotin $script:StoreRecordSetNew) {
          throw 'BAD_REQUEST:A set of saves changes records that are there'
        }
        if ($save.titleId) { $one.titleId = [string]$save.titleId }
        $saved = Save-Record $one
        $answer = @{ ok=$true; entity=[string]$save.entity; record=$saved.record; headEventId=$saved.headEventId }
        if ($null -ne $saved.mergedFields) { $answer.mergedFields = @($saved.mergedFields) }
        [void]$results.Add($answer)
        $done++
      } catch {
        $reason = [string]$_.Exception.Message
        $status = 500
        if ($reason.StartsWith('BAD_REQUEST:')) { $status = 400; $reason = $reason.Substring(12) }
        elseif ($reason.StartsWith('CONFLICT:')) { $status = 409; $reason = $reason.Substring(9) }
        elseif ($reason.StartsWith('FORBIDDEN:')) { $status = 403; $reason = $reason.Substring(10) }
        [void]$results.Add(@{ ok=$false; status=$status; error=$reason })
      }
    }
    Complete-StoreBatch | Out-Null
  } finally { if ($script:StoreBatch) { Stop-StoreBatch } }
  return @{ results=@($results); saved=$done; failed=($saves.Count - $done) }
}

# A row of the overview and every row below it, parents before children.
function Get-RecordTree($state, [string]$entity, [string]$id, [bool]$includeArchived) {
  $found = New-Object 'System.Collections.Generic.List[object]'
  $entry = $null
  if ($state.records[$entity]) { $entry = $state.records[$entity][$id] }
  if ($null -eq $entry) { return ,$found }
  $found.Add(@{ entity=$entity; entry=$entry })
  $index = 0
  while ($index -lt $found.Count) {
    $item = $found[$index]
    $index++
    $child = $script:StoreHierarchy[$item.entity].child
    if (-not $child -or -not $state.records[$child]) { continue }
    $parentKey = $script:StoreHierarchy[$child].parentKey
    foreach ($candidate in $state.records[$child].Values) {
      if ($candidate.record[$parentKey] -ne $item.entry.record.id) { continue }
      if (-not $includeArchived -and $candidate.record.archivedAt) { continue }
      $found.Add(@{ entity=$child; entry=$candidate })
    }
  }
  return ,$found
}

function ConvertTo-SortOrder($value) {
  if ($value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal]) { return [double]$value }
  return [double]0
}

# What copying and deleting a row have in common: the row exists and the member can edit its title.
function Get-HierarchyTarget($request, $state) {
  $entity = [string]$request.entity
  if (-not $script:StoreHierarchy.ContainsKey($entity)) {
    throw 'BAD_REQUEST:Only titles, versions, tasks and language rows can be copied or deleted'
  }
  $memberId = [string]$request.memberId
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  $id = [string]$request.id
  if ($state.deleted.ContainsKey("$entity|$id")) { throw 'CONFLICT:Record was deleted' }
  $current = $null
  if ($id -and $state.records[$entity]) { $current = $state.records[$entity][$id] }
  if ($null -eq $current) { throw 'CONFLICT:Record does not exist' }
  $titleId = [string]$current.titleId
  $editable = Get-VisibleTitleIds $state $memberId 'edit'
  if (-not $editable.Contains($titleId)) { throw 'BAD_REQUEST:Selected member cannot edit this title' }
  return @{ entity=$entity; id=[string]$current.record.id; memberId=$memberId; current=$current; titleId=$titleId }
}

# Schema v2 constraint hierarchy-delete. The row and every row below it get the same deletedAt in
# one operation. Nothing is deleted while daily work is recorded under any of them.
function Remove-HierarchyRecord($request) {
  $request = ConvertTo-Plain $request
  $state = Get-StoreState
  $target = Get-HierarchyTarget $request $state
  if (-not $request.baseEventId -or $request.baseEventId -ne $target.current.headEventId) { throw 'CONFLICT:Stale baseEventId' }
  $tree = Get-RecordTree $state $target.entity $target.id $true
  $rowIds = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($item in $tree) {
    if ($item.entity -eq 'LanguageRow') { [void]$rowIds.Add([string]$item.entry.record.id) }
  }
  if ($state.records.DailyWorkEntry) {
    foreach ($entry in $state.records.DailyWorkEntry.Values) {
      $work = $entry.record
      if (-not $work.voidedAt -and $work.languageRowId -and $rowIds.Contains([string]$work.languageRowId)) {
        throw 'CONFLICT:Daily work is recorded under this record'
      }
    }
  }
  if ($target.entity -eq 'Title' -and $state.records.WeeklySubmission) {
    foreach ($entry in $state.records.WeeklySubmission.Values) {
      if ($entry.titleId -eq $target.titleId) { throw 'CONFLICT:Weekly reports were submitted for this title' }
    }
  }
  $now = [DateTime]::UtcNow.ToString('o')
  $changes = New-Object 'System.Collections.Generic.List[object]'
  $deletedIds = @()
  foreach ($item in $tree) {
    $next = ConvertTo-Plain $item.entry.record
    $next.deletedAt = $now
    $next.updatedAt = $now
    $next.updatedByMemberId = $target.memberId
    # The deletion replaces every newest version of the row.
    $parents = @([string]$item.entry.headEventId)
    foreach ($other in @($item.entry.headEventIds)) {
      if ($other -and $other -notin $parents) { $parents += [string]$other }
    }
    $changes.Add(@{ entity=$item.entity; recordId=[string]$next.id; baseEventIds=$parents; data=$next })
    $deletedIds += [string]$next.id
  }
  $operationDir = Join-Path (Get-TitleRecordsPath ([string]$target.titleId)) 'operations'
  if (-not [IO.Directory]::Exists($operationDir)) { throw 'BAD_REQUEST:Operation folder missing' }
  $operationId = Add-OperationSet $operationDir $changes.ToArray() $target.memberId
  return @{ entity=$target.entity; id=$target.id; titleId=$target.titleId; deletedAt=$now;
    deletedIds=$deletedIds; headEventId=$operationId }
}

# Whether a row is archived itself or stands below an archived row.
function Test-HierarchyArchived($state, [string]$entity, $entry) {
  while ($entry) {
    if ($entry.record.archivedAt) { return $true }
    $parentEntity = $script:StoreHierarchy[$entity].parent
    if (-not $parentEntity -or -not $state.records[$parentEntity]) { return $false }
    $entry = $state.records[$parentEntity][[string]$entry.record[$script:StoreHierarchy[$entity].parentKey]]
    $entity = $parentEntity
  }
  return $false
}

# The changes that take a version and everything below it to another title: the same records,
# written again so that the folder of the new title holds their newest version. Only a version
# without daily work and without a confirmed budget can go (Schema v2 constraint hierarchy-move).
function Get-TitleTransferChanges($state, [string]$versionId) {
  $tree = Get-RecordTree $state 'Version' $versionId $true
  $rowIds = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  $taskIds = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($item in $tree) {
    if ($item.entity -eq 'LanguageRow') { [void]$rowIds.Add([string]$item.entry.record.id) }
    if ($item.entity -eq 'Task') { [void]$taskIds.Add([string]$item.entry.record.id) }
  }
  if ($state.records.DailyWorkEntry) {
    foreach ($entry in $state.records.DailyWorkEntry.Values) {
      $work = $entry.record
      if (-not $work.voidedAt -and $work.languageRowId -and $rowIds.Contains([string]$work.languageRowId)) {
        throw 'CONFLICT:A version with daily work cannot move to another title'
      }
    }
  }
  if ($state.records.BudgetRevision) {
    foreach ($entry in $state.records.BudgetRevision.Values) {
      if ($rowIds.Contains([string]$entry.record.languageRowId)) {
        throw 'CONFLICT:A version with a confirmed budget cannot move to another title'
      }
    }
  }
  $moving = New-Object 'System.Collections.Generic.List[object]'
  # The version itself is written by the caller, with its new title and place.
  foreach ($item in $tree) {
    if ($item.entity -ne 'Version') { $moving.Add(@{ entity=[string]$item.entity; entry=$item.entry }) }
  }
  # The comments on its tasks belong to the title of the task, so they go along.
  if ($state.records.WeeklyNote) {
    foreach ($entry in $state.records.WeeklyNote.Values) {
      if ($taskIds.Contains([string]$entry.record.taskId)) { $moving.Add(@{ entity='WeeklyNote'; entry=$entry }) }
    }
  }
  # What its language rows measured day by day is kept with the title of the row, so it goes along too (constraint language-row-day).
  if ($state.records.LanguageRowDay) {
    foreach ($entry in $state.records.LanguageRowDay.Values) {
      if ($rowIds.Contains([string]$entry.record.languageRowId)) { $moving.Add(@{ entity='LanguageRowDay'; entry=$entry }) }
    }
  }
  $changes = New-Object 'System.Collections.Generic.List[object]'
  foreach ($item in $moving) {
    if ($item.entry.conflict) { throw 'CONFLICT:Workspace contains unresolved record conflicts' }
    $parents = @([string]$item.entry.headEventId)
    foreach ($other in @($item.entry.headEventIds)) {
      if ($other -and $other -notin $parents) { $parents += [string]$other }
    }
    $changes.Add(@{ entity=$item.entity; recordId=[string]$item.entry.record.id; baseEventIds=$parents;
      data=(ConvertTo-Plain $item.entry.record) })
  }
  return ,$changes
}

# ---- custom columns (Schema v2 constraints custom-date-column and custom-date-value) ------------
# The two entities were made for dates and keep their names; since 2026-12-16 a column holds dates,
# texts, numbers or one of its own choices, and each kind has its own field in the value record.

$script:CustomValueFields = @{ date='date'; text='text'; number='number'; choice='optionId' }

# A column saved before there were kinds holds dates.
function Get-CustomColumnType($column) {
  if ([string]$column.valueType -cin @('text', 'number', 'choice')) { return [string]$column.valueType }
  return 'date'
}

# Names that differ only in case or in the width of their characters count as the same.
function Get-CustomNameKey($name) {
  return ([string]$name).Trim().Normalize([Text.NormalizationForm]::FormKC).ToUpperInvariant()
}

# Zero is a value; nothing and an empty text are none.
function Test-CustomFilled($value) {
  return ($null -ne $value -and -not ($value -is [string] -and $value -eq ''))
}

# Whether a record holds a value in its column. A choice that was taken out of the column counts as none.
function Test-CustomValueHeld($column, $record) {
  $value = $record[$script:CustomValueFields[(Get-CustomColumnType $column)]]
  if (-not (Test-CustomFilled $value)) { return $false }
  if ((Get-CustomColumnType $column) -ne 'choice') { return $true }
  foreach ($option in @($column.options)) { if ($option -and [string]$option.id -eq [string]$value) { return $true } }
  return $false
}

# The choices of a column as they are saved: 1 to 100 of them, each with an ID that stays when it is renamed.
function Get-CheckedColumnOptions($options) {
  $names = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
  $ids = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  $checked = @()
  foreach ($option in @($options)) {
    if ($null -eq $option) { continue }
    if ($option -isnot [System.Collections.IDictionary] -or $option.label -isnot [string]) { throw 'BAD_REQUEST:A choice needs a name of 1 to 40 characters' }
    $label = $option.label.Trim()
    if (-not $label -or $label.Length -gt 40) { throw 'BAD_REQUEST:A choice needs a name of 1 to 40 characters' }
    if (-not $names.Add((Get-CustomNameKey $label))) { throw 'BAD_REQUEST:Two choices of a column have the same name' }
    $optionId = [string]$option.id
    if (-not $optionId) { $optionId = [guid]::NewGuid().ToString() }
    if ($optionId -notmatch '^[0-9A-Za-z-]{1,64}$' -or -not $ids.Add($optionId)) { throw 'BAD_REQUEST:options is not a list of choices' }
    $checked += @{ id=$optionId; label=$label }
  }
  if ($checked.Count -lt 1 -or $checked.Count -gt 100) { throw 'BAD_REQUEST:A column of choices needs 1 to 100 choices' }
  return $checked
}

# The value of a row fits the kind of its column; the fields of the other kinds stay empty.
# before: the record as it was, if there was one.
function Set-CheckedCustomValue($column, $record, $before) {
  $own = $script:CustomValueFields[(Get-CustomColumnType $column)]
  foreach ($field in $script:CustomValueFields.Values) {
    if ($field -eq $own) { continue }
    if ((Test-CustomFilled $record[$field]) -and -not ($before -and (Test-SameValue ($record[$field]) ($before[$field])))) {
      throw 'BAD_REQUEST:This column holds values of another kind'
    }
    $record[$field] = $null
  }
  if ($own -eq 'text') {
    $record.text = ([string]$record.text -replace '\s*[\r\n]+\s*', ' ').Trim()
    if ($record.text.Length -gt 500) { throw 'BAD_REQUEST:A text of a custom column has 500 characters at most' }
  }
  if (-not (Test-CustomFilled $record[$own])) { $record[$own] = $null; return }
  if ($column.sumRows -eq $true -and [string]$record.rowEntity -ne 'LanguageRow') {
    throw 'BAD_REQUEST:This column takes numbers on language rows only'
  }
  if ($own -eq 'number' -and [math]::Abs([double]$record.number) -gt 1e12) { throw 'BAD_REQUEST:Invalid value for number (number?)' }
  if ($own -eq 'optionId' -and -not (Test-CustomValueHeld $column $record) -and
      -not ($before -and [string]$before.optionId -eq [string]$record.optionId)) {
    throw 'CONFLICT:This choice is no longer in the column. Reload the overview.'
  }
}

# What a version holds in custom columns goes with it when it changes titles (constraints
# hierarchy-move and custom-date-value). A value goes to the column of the same name and kind in
# the new title; where there is none, the column is copied there. A choice goes to the choice of
# the same name, which is added to the column where it is missing. A value in a column for every
# title stays in that column. A value record keeps its ID and gets its newest version in the
# folder of the new title, so nothing that holds a value stays behind.
# Returns the changes for the new title, the changes for the old one, how many values went along
# and the names of the columns that were added.
function Get-CustomDateTransfer($state, [string]$versionId, [string]$fromTitleId, [string]$toTitleId, [string]$memberId) {
  $result = @{ destination=(New-Object 'System.Collections.Generic.List[object]');
    source=(New-Object 'System.Collections.Generic.List[object]'); count=0; columns=@() }
  if (-not $state.records.CustomDateColumn -or -not $state.records.CustomDateValue) { return $result }
  $rowIds = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($item in (Get-RecordTree $state 'Version' $versionId $true)) { [void]$rowIds.Add([string]$item.entry.record.id) }
  $targets = @{}
  $names = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
  $lastOrder = -1
  foreach ($entry in $state.records.CustomDateColumn.Values) {
    if ($entry.titleId -ne $toTitleId -or $entry.record.deletedAt) { continue }
    $targets["$(Get-CustomColumnType $entry.record)|$(Get-CustomNameKey $entry.record.name)"] = $entry
    [void]$names.Add((Get-CustomNameKey $entry.record.name))
    $lastOrder = [math]::Max($lastOrder, (ConvertTo-SortOrder $entry.record.sortOrder))
  }
  $now = [DateTime]::UtcNow.ToString('o')
  $change = { param($kind, $entry, $data)
    $data.updatedAt = $now
    $data.updatedByMemberId = $memberId
    $parents = @([string]$entry.headEventId)
    foreach ($other in @($entry.headEventIds)) { if ($other -and $other -notin $parents) { $parents += [string]$other } }
    @{ entity=$kind; recordId=[string]$data.id; baseEventIds=$parents; data=$data } }
  # The values of the moved rows, by the column they stand in; what the new title already holds.
  $byColumn = @{}
  $held = @{}
  foreach ($entry in $state.records.CustomDateValue.Values) {
    $value = $entry.record
    $column = $state.records.CustomDateColumn[[string]$value.columnId]
    if ($null -eq $column -or $column.record.deletedAt) { continue }
    if ($column.titleId -eq $toTitleId) { $held["$($value.columnId)|$($value.rowId)"] = $entry }
    if (($column.titleId -and $column.titleId -ne $fromTitleId) -or -not $rowIds.Contains([string]$value.rowId)) { continue }
    if ($entry.conflict) { throw 'CONFLICT:Workspace contains unresolved record conflicts' }
    if (-not $column.titleId) {
      # The column is there in the new title as well: only the folder of the value changes.
      if (Test-CustomValueHeld $column.record $value) { $result.count++ }
      $result.destination.Add((& $change 'CustomDateValue' $entry (ConvertTo-Plain $value)))
      continue
    }
    $columnId = [string]$column.record.id
    if (-not $byColumn.ContainsKey($columnId)) { $byColumn[$columnId] = @() }
    $byColumn[$columnId] += ,$entry
  }
  foreach ($columnId in $byColumn.Keys) {
    $column = $state.records.CustomDateColumn[$columnId].record
    $type = Get-CustomColumnType $column
    $field = $script:CustomValueFields[$type]
    $filled = @($byColumn[$columnId] | Where-Object { Test-CustomValueHeld $column $_.record })
    $target = $targets["$type|$(Get-CustomNameKey $column.name)"]
    # The choices of the old column by their ID in the new one.
    $optionIds = @{}
    if ($target) {
      $targetId = [string]$target.record.id
      if ($type -eq 'choice') {
        if ($target.conflict) { throw 'CONFLICT:Workspace contains unresolved record conflicts' }
        $widened = ConvertTo-Plain $target.record
        $added = $false
        foreach ($option in @($column.options)) {
          if (@($filled | Where-Object { [string]$_.record.optionId -eq [string]$option.id }).Count -eq 0) { continue }
          $same = @($widened.options | Where-Object { (Get-CustomNameKey $_.label) -eq (Get-CustomNameKey $option.label) })
          if ($same.Count -eq 0) {
            $same = @(@{ id=[guid]::NewGuid().ToString(); label=[string]$option.label })
            $widened.options = @($widened.options) + $same
            $added = $true
          }
          $optionIds[[string]$option.id] = [string]$same[0].id
        }
        if ($added) { $result.destination.Add((& $change 'CustomDateColumn' $target $widened)) }
      }
    } else {
      # A column that holds nothing for these rows is not worth copying.
      if ($filled.Count -eq 0) { continue }
      $copy = ConvertTo-Plain $column
      # A column of the same name that holds values of another kind keeps its name; the copy is numbered.
      for ($number = 2; -not $names.Add((Get-CustomNameKey $copy.name)); $number++) {
        $copy.name = "$(([string]$column.name).Substring(0, [math]::Min(([string]$column.name).Length, 34))) ($number)"
      }
      $copy.id = [guid]::NewGuid().ToString()
      $copy.titleId = $toTitleId
      $lastOrder++
      $copy.sortOrder = $lastOrder
      $copy.createdAt = $now
      $copy.createdByMemberId = $memberId
      $copy.updatedAt = $now
      $copy.updatedByMemberId = $memberId
      $result.destination.Add(@{ entity='CustomDateColumn'; recordId=$copy.id; baseEventIds=@(); data=$copy })
      $result.columns += [string]$copy.name
      $targetId = $copy.id
    }
    foreach ($entry in $byColumn[$columnId]) {
      $value = ConvertTo-Plain $entry.record
      $existing = $held["$targetId|$($value.rowId)"]
      $holds = Test-CustomValueHeld $column $value
      if ($holds) { $result.count++ }
      if ($optionIds.ContainsKey([string]$value.optionId)) { $value.optionId = $optionIds[[string]$value.optionId] }
      if ($null -eq $existing) {
        $value.columnId = $targetId
        $result.destination.Add((& $change 'CustomDateValue' $entry $value))
      } elseif ($holds) {
        # The new title already has a record for this row and column: it takes the value, and the
        # record of the old title is left without one.
        $taken = ConvertTo-Plain $existing.record
        $taken[$field] = $value[$field]
        $result.destination.Add((& $change 'CustomDateValue' $existing $taken))
        $value[$field] = $null
        $result.source.Add((& $change 'CustomDateValue' $entry $value))
      }
    }
  }
  return $result
}

# Schema v2 constraint hierarchy-move. A row takes a new place among its siblings, or moves under
# another row of the same title; a version may also move to another title. $request.orderedIds
# lists the rows under the new parent in their new order, the moved row among them; each one gets
# its place in that list as sortOrder.
function Move-HierarchyRecord($request) {
  $request = ConvertTo-Plain $request
  $state = Get-StoreState
  $target = Get-HierarchyTarget $request $state
  $entity = $target.entity
  if (-not $request.baseEventId -or $request.baseEventId -ne $target.current.headEventId) { throw 'CONFLICT:Stale baseEventId' }
  if ($request.orderedIds -isnot [array] -or $request.orderedIds.Count -lt 1 -or $request.orderedIds.Count -gt 5000) {
    throw 'BAD_REQUEST:orderedIds is required'
  }
  if (Test-HierarchyArchived $state $entity $target.current) { throw 'BAD_REQUEST:An archived record cannot be moved' }
  $parentKey = $script:StoreHierarchy[$entity].parentKey
  $parentId = $null
  $transfers = $false
  if ($parentKey) {
    $parentEntity = $script:StoreHierarchy[$entity].parent
    $parent = $null
    if ($request.parentId -is [string] -and $request.parentId -and $state.records[$parentEntity]) {
      $parent = $state.records[$parentEntity][$request.parentId]
    }
    if ($null -eq $parent) { throw "BAD_REQUEST:An existing $parentKey is required" }
    # The records of a title are stored in its folder, so a task or language row stays within its
    # title. A version is the row directly under a title, so it can change titles.
    $transfers = $parent.titleId -ne $target.titleId
    if ($transfers -and $entity -ne 'Version') { throw 'BAD_REQUEST:Only a version can move to another title' }
    if (Test-HierarchyArchived $state $parentEntity $parent) { throw 'BAD_REQUEST:A record cannot be moved under an archived record' }
    $parentId = [string]$parent.record.id
  }
  $editable = Get-VisibleTitleIds $state $target.memberId 'edit'
  $folderTitleId = $target.titleId
  $transferred = $null
  if ($transfers) {
    if (-not $editable.Contains([string]$parent.titleId)) { throw 'BAD_REQUEST:Selected member cannot edit this title' }
    $transferred = Get-TitleTransferChanges $state $target.id
    $folderTitleId = [string]$parent.titleId
    $customDates = Get-CustomDateTransfer $state $target.id $target.titleId $folderTitleId $target.memberId
    foreach ($change in $customDates.destination) { $transferred.Add($change) }
  }
  $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  $entries = @()
  $listsMoved = $false
  foreach ($itemId in $request.orderedIds) {
    if ($itemId -isnot [string] -or -not $seen.Add($itemId)) { throw 'BAD_REQUEST:orderedIds must list each record once' }
    $entry = $null
    if ($state.records[$entity]) { $entry = $state.records[$entity][$itemId] }
    if ($null -eq $entry) { throw 'BAD_REQUEST:orderedIds must list existing records' }
    if ($entry.record.id -eq $target.id) { $listsMoved = $true }
    elseif ($parentKey -and $entry.record[$parentKey] -ne $parentId) {
      throw 'BAD_REQUEST:orderedIds must list the records under the new parent'
    }
    if (-not $editable.Contains([string]$entry.titleId)) { throw 'BAD_REQUEST:Selected member cannot edit this title' }
    if ($entry.conflict) { throw 'CONFLICT:Workspace contains unresolved record conflicts' }
    $entries += ,$entry
  }
  if (-not $listsMoved) { throw 'BAD_REQUEST:orderedIds must include the moved record' }
  $now = [DateTime]::UtcNow.ToString('o')
  $titles = Join-Path $script:StoreRoot $script:StoreTitlesFolder
  $changes = New-Object 'System.Collections.Generic.List[object]'
  $updatedIds = @()
  for ($index = 0; $index -lt $entries.Count; $index++) {
    $entry = $entries[$index]
    $isMoved = $entry.record.id -eq $target.id
    $order = $entry.record.sortOrder
    $samePlace = ($order -is [int] -or $order -is [long] -or $order -is [double] -or $order -is [decimal]) -and $order -eq $index
    $sameParent = -not $isMoved -or -not $parentKey -or $entry.record[$parentKey] -eq $parentId
    if ($samePlace -and $sameParent) { continue }
    $next = ConvertTo-Plain $entry.record
    $next.sortOrder = $index
    if ($isMoved -and $parentKey) { $next[$parentKey] = $parentId }
    $next.updatedAt = $now
    $next.updatedByMemberId = $target.memberId
    $parents = @([string]$entry.headEventId)
    foreach ($other in @($entry.headEventIds)) {
      if ($other -and $other -notin $parents) { $parents += [string]$other }
    }
    $change = @{ entity=$entity; recordId=[string]$next.id; baseEventIds=$parents; data=$next }
    $updatedIds += [string]$next.id
    if ($parentKey) { $changes.Add($change); continue }
    # Each title is stored in its own folder, so its new place is written there.
    $operationDir = Join-Path (Join-Path $titles ([string]$entry.titleId)) 'operations'
    if (-not [IO.Directory]::Exists($operationDir)) { throw 'BAD_REQUEST:Operation folder missing' }
    Add-OperationSet $operationDir @($change) $target.memberId | Out-Null
  }
  if ($transferred) {
    foreach ($change in $transferred) {
      $changes.Add($change)
      $updatedIds += [string]$change.recordId
    }
  }
  if ($changes.Count -gt 0) {
    $operationDir = Join-Path (Join-Path $titles $folderTitleId) 'operations'
    if (-not [IO.Directory]::Exists($operationDir)) { throw 'BAD_REQUEST:Operation folder missing' }
    Add-OperationSet $operationDir $changes.ToArray() $target.memberId | Out-Null
  }
  $moved = @{ entity=$entity; id=$target.id; parentId=$parentId; titleId=$folderTitleId; updatedIds=$updatedIds }
  if ($transfers) {
    # Dates that an existing record of the new title took over are cleared where they came from.
    if ($customDates.source.Count -gt 0) {
      $operationDir = Join-Path (Join-Path $titles $target.titleId) 'operations'
      Add-OperationSet $operationDir $customDates.source.ToArray() $target.memberId | Out-Null
    }
    $moved.customDateCount = $customDates.count
    $moved.customColumns = @($customDates.columns)
  }
  return $moved
}

# The fields a copy takes over from its source, as listed by Schema v2 constraint hierarchy-copy.
function Get-CopiedFields([string]$entity) {
  foreach ($constraint in @($script:StoreSchema.constraints)) {
    if ($constraint.id -eq 'hierarchy-copy' -and $constraint.copiedFields) { return ,@($constraint.copiedFields[$entity]) }
  }
  throw 'BAD_REQUEST:Schema constraint hierarchy-copy does not list the copied fields'
}

# Schema v2 constraint hierarchy-copy. The row and the rows below it are written again under new
# IDs in one operation. A copy takes over the structure and the plan; every other field starts
# as on a new row. $request.name is the name of the copy (a language row keeps its language).
function Copy-HierarchyRecord($request) {
  $request = ConvertTo-Plain $request
  $state = Get-StoreState
  $target = Get-HierarchyTarget $request $state
  $entity = $target.entity
  $source = $target.current.record
  if ($source.archivedAt) { throw 'BAD_REQUEST:An archived record cannot be copied' }
  $name = $null
  if ($entity -ne 'LanguageRow') {
    $name = $request.name
    if ($name -isnot [string] -or [string]::IsNullOrWhiteSpace($name) -or $name.Trim().Length -gt 160) {
      throw 'BAD_REQUEST:name is required'
    }
    $name = $name.Trim()
  }
  $tree = Get-RecordTree $state $entity $target.id $false
  $newIds = @{}
  foreach ($item in $tree) { $newIds[[string]$item.entry.record.id] = [guid]::NewGuid().ToString() }

  # The copy goes after its source: halfway to the next position in use, or one past the last.
  $parentKey = $script:StoreHierarchy[$entity].parentKey
  $position = ConvertTo-SortOrder $source.sortOrder
  $following = $null
  foreach ($sibling in $state.records[$entity].Values) {
    if ($parentKey -and $sibling.record[$parentKey] -ne $source[$parentKey]) { continue }
    $order = ConvertTo-SortOrder $sibling.record.sortOrder
    if ($order -gt $position -and ($null -eq $following -or $order -lt $following)) { $following = $order }
  }
  $copyOrder = $position + 1
  if ($null -ne $following) { $copyOrder = ($position + $following) / 2 }

  $now = [DateTime]::UtcNow.ToString('o')
  $titleId = $target.titleId
  if ($entity -eq 'Title') { $titleId = $newIds[[string]$source.id] }
  $changes = New-Object 'System.Collections.Generic.List[object]'
  $first = $null
  foreach ($item in $tree) {
    $kind = [string]$item.entity
    $from = $item.entry.record
    $copy = @{}
    $carried = Get-CopiedFields $kind
    foreach ($definition in $script:StoreSchema.entities[$kind].fields) {
      $key = [string]$definition.key
      if ($key -in $carried -and $from.ContainsKey($key)) { $copy[$key] = ConvertTo-Plain $from[$key] }
      else { $copy[$key] = Get-DefaultValue ([string]$definition.type) }
    }
    $copy.id = $newIds[[string]$from.id]
    $itemParentKey = $script:StoreHierarchy[$kind].parentKey
    if ($itemParentKey -and $newIds.ContainsKey([string]$from[$itemParentKey])) {
      $copy[$itemParentKey] = $newIds[[string]$from[$itemParentKey]]
    }
    $copy.createdAt = $now
    $copy.createdByMemberId = $target.memberId
    $copy.updatedAt = $now
    $copy.updatedByMemberId = $target.memberId
    if ($kind -eq 'Title' -and $copy.visibility -cnotin @('public', 'confidential')) { $copy.visibility = 'public' }
    if ($null -eq $first) {
      if ($name) { $copy.name = $name }
      $copy.sortOrder = $copyOrder
      $first = $copy
    }
    $changes.Add(@{ entity=$kind; recordId=[string]$copy.id; baseEventIds=@(); data=$copy })
  }
  $rowCount = $changes.Count
  # The values in custom columns are copied with their rows; a copied title also gets copies of its
  # own columns, and goes on using those for every title (Schema v2 constraint custom-date-value).
  $stamp = { param($record)
    $record.id = [guid]::NewGuid().ToString()
    $record.createdAt = $now
    $record.createdByMemberId = $target.memberId
    $record.updatedAt = $now
    $record.updatedByMemberId = $target.memberId }
  $columnIds = @{}
  if ($state.records.CustomDateColumn) {
    foreach ($entry in $state.records.CustomDateColumn.Values) {
      if (($entry.titleId -and $entry.titleId -ne $target.titleId) -or $entry.record.deletedAt) { continue }
      $columnIds[[string]$entry.record.id] = [string]$entry.record.id
      if ($entity -ne 'Title' -or -not $entry.titleId) { continue }
      $column = ConvertTo-Plain $entry.record
      & $stamp $column
      $column.titleId = $titleId
      $columnIds[[string]$entry.record.id] = $column.id
      $changes.Add(@{ entity='CustomDateColumn'; recordId=$column.id; baseEventIds=@(); data=$column })
    }
  }
  if ($state.records.CustomDateValue) {
    foreach ($entry in $state.records.CustomDateValue.Values) {
      $value = $entry.record
      if (-not $newIds.ContainsKey([string]$value.rowId) -or -not $columnIds.ContainsKey([string]$value.columnId) -or
          -not (Test-CustomValueHeld $state.records.CustomDateColumn[[string]$value.columnId].record $value)) { continue }
      $copied = ConvertTo-Plain $value
      & $stamp $copied
      $copied.columnId = $columnIds[[string]$value.columnId]
      $copied.rowId = $newIds[[string]$value.rowId]
      $changes.Add(@{ entity='CustomDateValue'; recordId=$copied.id; baseEventIds=@(); data=$copied })
    }
  }
  if ($entity -eq 'Title') {
    $folder = Get-TitleRecordsPath $titleId
    [IO.Directory]::CreateDirectory((Join-Path $folder 'operations')) | Out-Null
    Write-NewJsonFile (Join-Path $folder 'manifest.json') @{ titleId=$titleId;
      templateVersion=$script:StoreSchema.folderTemplate.version; initializedAt=$now }
  }
  $operationDir = Join-Path (Get-TitleRecordsPath $titleId) 'operations'
  if (-not [IO.Directory]::Exists($operationDir)) { throw 'BAD_REQUEST:Operation folder missing' }
  $operationId = Add-OperationSet $operationDir $changes.ToArray() $target.memberId
  return @{ record=$first; headEventId=$operationId; titleId=$titleId; copiedCount=$rowCount }
}
