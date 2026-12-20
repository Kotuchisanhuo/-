# The folders people keep their work files in (Schema v2 constraint work-folders). They sit
# directly in the data folder, one inside the other as the rows are: title / version / task /
# language. A folder is named after its row, for people; which row it belongs to is written in a
# small hidden file inside it (the marker), so a folder that was renamed or could not be renamed
# is still known. A folder is made when its row is made, never deleted, and its files are never
# touched. The folder "BUG" inside the folder of a language row is made with it, as a place for
# people to keep material; the app reads nothing from it.
# Up to folder template 1 the folders sat under "files" and were made only when someone asked
# for them; a data folder from then is brought over when it is opened (Update-WorkFolderLayout).

$script:WorkFolderLegacyRootName = 'files'
# What the data folder holds besides the folders of the titles; no title folder takes these names.
$script:WorkFolderReservedNames = @('_Log', 'shared', 'titles', 'files', '_Import', '_Export')

# Schema v2 constraint work-folder-root. The folders of the titles sit in the data folder itself,
# or in a place of their own that the settings of the workspace name (one place for every PC
# that uses the data folder). The data folder then holds the records and the folders for
# handing files over only.
function Test-SameFolder([string]$left, [string]$right) {
  return [string]::Equals($left.TrimEnd('\', '/'), $right.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)
}
# Whether a folder is a given folder or lies inside it.
function Test-FolderWithin([string]$folder, [string]$outer) {
  $inner = $folder.TrimEnd('\', '/').Replace('/', '\') + '\'
  return $inner.StartsWith($outer.TrimEnd('\', '/').Replace('/', '\') + '\', [StringComparison]::OrdinalIgnoreCase)
}
# The place as it is saved: nothing for "in the data folder", or a full path that this PC can open.
function ConvertTo-WorkFolderRoot($value, $previous) {
  if ($null -eq $value) { return $null }
  if ($value -isnot [string]) { throw 'BAD_REQUEST:The folder for the titles is a full path' }
  $path = $value.Trim().TrimEnd('\', '/')
  if (-not $path) { return $null }
  if ($previous -is [string] -and (Test-SameFolder $path $previous)) { return $previous }
  if ($path.Length -gt 2048 -or $path -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)') {
    throw 'BAD_REQUEST:The folder for the titles is a full path'
  }
  try { $path = [IO.Path]::GetFullPath($path).TrimEnd('\') } catch { throw 'BAD_REQUEST:The folder for the titles is a full path' }
  if (Test-SameFolder $path $script:StoreRoot) { return $null }
  foreach ($name in @($script:StoreTitlesName, 'shared', '_Import', '_Export')) {
    if (Test-FolderWithin $path ([IO.Path]::Combine($script:StoreRoot, $name))) {
      throw 'BAD_REQUEST:The folder for the titles cannot be a folder the app keeps its own files in'
    }
  }
  try { [IO.Directory]::CreateDirectory($path) | Out-Null } catch { }
  if (-not [IO.Directory]::Exists($path)) { throw 'BAD_REQUEST:The folder for the titles cannot be opened from this PC' }
  return $path
}
# Whether the place for the titles can be opened from this PC. A share that is not connected
# can take long to say so, so the question is asked aside with a time limit, and the answer is
# kept for half a minute: saving a row never waits for a folder that is not there.
$script:WorkFolderRootCheck = $null
$script:WorkFolderRootMilliseconds = 3000
function Test-WorkFolderRootOpen([string]$root) {
  if (Test-SameFolder $root $script:StoreRoot) { return $true }
  $now = [DateTime]::UtcNow
  $kept = $script:WorkFolderRootCheck
  if ($kept -and $kept.root -eq $root -and ($now - $kept.at).TotalSeconds -lt 30) { return $kept.open }
  $open = $false
  $shell = [powershell]::Create()
  [void]$shell.AddScript('param($path) [IO.Directory]::Exists($path)').AddArgument($root)
  $handle = $shell.BeginInvoke()
  if ($handle.AsyncWaitHandle.WaitOne($script:WorkFolderRootMilliseconds)) {
    try { $open = [bool](@($shell.EndInvoke($handle))[0]) } catch { }
    $shell.Dispose()
  } else { [void]$shell.BeginStop($null, $null) }
  $script:WorkFolderRootCheck = @{ root=$root; at=$now; open=$open }
  return $open
}
# Where the folders of the titles are kept now.
function Get-WorkFolderRoot($state) {
  $setting = Get-WorkspaceSetting $state
  $path = if ($setting -and $setting.record.workFolderRoot -is [string]) { $setting.record.workFolderRoot.Trim() } else { '' }
  if ($path) { return $path }
  return [string]$script:StoreRoot
}
# Written into the folder of the records once the rows that were there got their folders.
$script:WorkFolderLayoutFile = 'work-folders.json'
$script:WorkFolderMarker = '.flowdesk.json'
$script:WorkFolderBugName = 'BUG'
$script:WorkFolderNameLimit = 60
# Whether a folder is shown in Explorer when it is opened; set by server.ps1 (not while the app
# runs without a person in front of it).
$script:WorkFolderOpen = $false
# What the folders of one parent hold: which rows claim which of them. Reading it means listing
# the parent and opening the marker of every folder in it, and on a network share that is slow:
# going through every folder of a data folder with 500 of them took 21 seconds on a NAS
# (2026-11-21), and that was done after every save. So what was read is kept:
#  - WorkFolderScanSeconds = 0 (the libraries, the tests): for one piece of work. Each piece of
#    work starts by forgetting everything (Reset-WorkFolderScans).
#  - WorkFolderScanSeconds > 0 (the server sets it): for that many seconds, from request to
#    request. After that a parent is listed again, and only the markers of the folders that are
#    new in it are opened: a marker is written once, when its folder is made, and goes where
#    its folder goes.
# What is kept is believed where it says that a row has a folder. Where it says that a row has
# none, the parent is listed before that is believed and before a folder is made in it (another
# PC may have made the folder since). What a person asks for on the screen - where the folder
# of a row is, opening it, making folders, a row that was renamed or moved - reads the folders
# on the way to that row anew, markers and all (Reset-WorkFolderScans 'anew').
$script:WorkFolderScans = @{}
$script:WorkFolderScanSeconds = 0
# How this piece of work reads ('kept' or 'anew'), and the parents it has listed or read itself.
$script:WorkFolderScanMode = 'anew'
$script:WorkFolderLooked = @{}
# The folders "BUG" that were asked for: one that is there is not asked for again.
$script:WorkFolderBugSeen = @{}

# Starts a piece of work with the folders. mode: 'kept' takes what was read before while it is
# kept; 'anew' reads every parent it comes by again. -Forget: nothing that was read is kept
# (the folders of the titles went to another place).
function Reset-WorkFolderScans([string]$mode = 'anew', [switch]$Forget) {
  $script:WorkFolderLooked = @{}
  $script:WorkFolderScanMode = $mode
  if ($Forget -or $script:WorkFolderScanSeconds -le 0) {
    $script:WorkFolderScans = @{}
    $script:WorkFolderBugSeen = @{}
  }
  # Nothing is known of the folders any more: they are gone through again from the start (Step-WorkFolderRound).
  if ($Forget) {
    $script:WorkFolderRound = $null
    $script:WorkFolderRoundClock = $null
  }
}

# Forgets what was read of a folder and of everything inside it: it was renamed or moved, or it
# is not where it was read to be.
function Clear-WorkFolderScans([string]$folder) {
  if (-not $folder) { return }
  $own = $folder.TrimEnd('\', '/').ToLowerInvariant()
  $inside = $own + '\'
  foreach ($table in @($script:WorkFolderScans, $script:WorkFolderLooked, $script:WorkFolderBugSeen)) {
    foreach ($key in @($table.Keys)) {
      if ($key -eq $own -or ([string]$key).StartsWith($inside, [StringComparison]::Ordinal)) { $table.Remove($key) }
    }
  }
}

# Whether the folder "BUG" of a language row is there. One that was seen is not asked for again;
# one that was not is asked for again once what is kept has run out.
function Test-WorkFolderBug([string]$bug) {
  $key = $bug.ToLowerInvariant()
  $seen = $script:WorkFolderBugSeen[$key]
  if ($seen -and ($seen.there -or $seen.clock.Elapsed.TotalSeconds -lt $script:WorkFolderScanSeconds)) { return [bool]$seen.there }
  $there = [IO.Directory]::Exists($bug)
  $script:WorkFolderBugSeen[$key] = @{ there=$there; clock=[Diagnostics.Stopwatch]::StartNew() }
  return $there
}
function Set-WorkFolderBugSeen([string]$bug, [bool]$there) {
  $script:WorkFolderBugSeen[$bug.ToLowerInvariant()] = @{ there=$there; clock=[Diagnostics.Stopwatch]::StartNew() }
}

# The name of a row as a folder name: what Windows does not allow is replaced or cut off.
function ConvertTo-WorkFolderName([string]$name) {
  $text = [regex]::Replace(([string]$name), '[\\/:*?"<>|\x00-\x1f]', '_').Trim()
  if ($text.Length -gt $script:WorkFolderNameLimit) {
    $text = $text.Substring(0, $script:WorkFolderNameLimit)
    if ([char]::IsHighSurrogate($text[$text.Length - 1])) { $text = $text.Substring(0, $text.Length - 1) }
  }
  $text = $text.TrimEnd('.', ' ')
  if (-not $text) { $text = '_' }
  if ($text -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$') { $text = "_$text" }
  return $text
}

# The row a folder says it belongs to, as "Entity|id", or nothing.
function Read-WorkFolderMarker([string]$folder) {
  $path = [IO.Path]::Combine($folder, $script:WorkFolderMarker)
  if (-not [IO.File]::Exists($path)) { return $null }
  try { $saved = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path)) } catch { return $null }
  if ($saved.entity -isnot [string] -or $saved.id -isnot [string] -or -not $saved.id) { return $null }
  return "$($saved.entity)|$($saved.id.ToLowerInvariant())"
}

function Write-WorkFolderMarker([string]$folder, [string]$entity, [string]$id) {
  $path = [IO.Path]::Combine($folder, $script:WorkFolderMarker)
  if ([IO.File]::Exists($path)) { [IO.File]::SetAttributes($path, [IO.FileAttributes]::Normal) }
  $json = ConvertTo-Json -InputObject @{ entity=$entity; id=$id; workspaceId=[string]$script:StoreManifest.workspaceId } -Compress
  [IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding($false)))
  [IO.File]::SetAttributes($path, [IO.FileAttributes]::Hidden)
}

# The marker of a folder that was made just now. Says whether it was written: it is not when a
# marker is there after all (another PC made the folder at the same moment); that one is then read.
function New-WorkFolderMarker([string]$folder, [string]$entity, [string]$id) {
  $path = [IO.Path]::Combine($folder, $script:WorkFolderMarker)
  $json = ConvertTo-Json -InputObject @{ entity=$entity; id=$id; workspaceId=[string]$script:StoreManifest.workspaceId } -Compress
  $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($json)
  $stream = $null
  try { $stream = New-Object System.IO.FileStream($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None) } catch { return $false }
  try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
  [IO.File]::SetAttributes($path, [IO.FileAttributes]::Hidden)
  return $true
}

# The folders directly in a folder: which rows claim which of them (claimed: "Entity|id" -> the
# names of the folders), every name with the row that claims it ('' for a folder without a
# marker), and when each folder was made (made; 0 for one this process made itself). there: the
# folder could be listed. -List: the folder is listed now even where what was read is kept.
function Get-WorkFolderScan([string]$parent, [switch]$List) {
  $key = $parent.ToLowerInvariant()
  $kept = $script:WorkFolderScans[$key]
  if ($kept) {
    if ($script:WorkFolderLooked.ContainsKey($key)) { return $kept }
    if ($script:WorkFolderScanMode -eq 'kept' -and -not $List -and
        $kept.clock.Elapsed.TotalSeconds -lt $script:WorkFolderScanSeconds) { return $kept }
  }
  $script:WorkFolderLooked[$key] = $true
  # Listed again: a folder that was there keeps what its marker said, unless everything is read anew.
  $before = $null
  if ($kept -and $script:WorkFolderScanMode -eq 'kept') { $before = $kept }
  $scan = @{ claimed=@{}; names=@{}; made=@{}; there=$true; clock=[Diagnostics.Stopwatch]::StartNew() }
  $directories = $null
  try { $directories = ([IO.DirectoryInfo]$parent).GetDirectories() } catch { $directories = $null }
  if ($null -eq $directories) {
    $scan.there = $false
    # A folder that is there but cannot be listed at this moment is not kept as an empty one.
    if ([IO.Directory]::Exists($parent)) {
      $script:WorkFolderScans.Remove($key)
      $script:WorkFolderLooked.Remove($key)
      return $scan
    }
  } else {
    foreach ($directory in $directories) {
      $lower = $directory.Name.ToLowerInvariant()
      $made = [long]$directory.CreationTimeUtc.Ticks
      $mark = ''
      # A folder this process made itself (made 0) has the marker it was given then.
      if ($before -and $before.names[$lower] -and $before.names[$lower] -ne 'Reserved|' -and $before.made.ContainsKey($lower) -and
          ($before.made[$lower] -eq $made -or $before.made[$lower] -eq 0)) {
        $mark = [string]$before.names[$lower]
      } else { $mark = [string](Read-WorkFolderMarker $directory.FullName) }
      $scan.names[$lower] = $mark
      $scan.made[$lower] = $made
      if ($mark) {
        if (-not $scan.claimed.ContainsKey($mark)) { $scan.claimed[$mark] = @() }
        $scan.claimed[$mark] += $directory.Name
      }
    }
    # In the data folder itself the names of what the app keeps there are taken: its own
    # folders (also while they are not there yet) and its files.
    if (Test-SameFolder $parent $script:StoreRoot) {
      $taken = @($script:WorkFolderReservedNames) + @(([IO.DirectoryInfo]$parent).GetFiles() | ForEach-Object { $_.Name })
      foreach ($name in $taken) {
        $lower = $name.ToLowerInvariant()
        $claims = [string]$scan.names[$lower]
        if ($claims -and $scan.claimed.ContainsKey($claims)) {
          $scan.claimed[$claims] = @($scan.claimed[$claims] | Where-Object { $_.ToLowerInvariant() -ne $lower })
          if ($scan.claimed[$claims].Count -eq 0) { $scan.claimed.Remove($claims) }
        }
        $scan.names[$lower] = 'Reserved|'
      }
    }
  }
  $script:WorkFolderScans[$key] = $scan
  return $scan
}

# ---- going through the folders while nobody asks for anything ----------------------------------
# The server calls Step-WorkFolderRound between requests. A round goes through the folders of
# the rows, from the place of the titles down, a few at a time: each is listed again (and the
# markers of what is new in it are opened). A round starts when the data folder was opened and
# then each time half of the time has passed for which what was read is kept, so while the app
# is in use what is kept does not run out, and nobody waits for folders to be read. Read in one
# go, the folders of a data folder took 21 seconds on a NAS: at the start of the app before it
# answered at all, and again whenever what was kept had run out (2026-11-21).
$script:WorkFolderRound = $null
# Since when the last round is over; nothing while none was made in this data folder.
$script:WorkFolderRoundClock = $null
function Test-WorkFolderRoundDue {
  if ($script:WorkFolderScanSeconds -le 0) { return $false }
  if ($null -ne $script:WorkFolderRound) { return $true }
  return ($null -eq $script:WorkFolderRoundClock -or $script:WorkFolderRoundClock.Elapsed.TotalSeconds -ge ($script:WorkFolderScanSeconds / 2))
}
# Goes on with the round for about this long. Says whether the round is still going on.
function Step-WorkFolderRound([int]$milliseconds = 250) {
  if (-not (Test-WorkFolderRoundDue)) { return $false }
  try {
    if ($null -eq $script:WorkFolderRound) {
      $script:WorkFolderRound = New-Object System.Collections.Queue
      $root = Get-WorkFolderRoot (Get-StoreState)
      if (Test-WorkFolderRootOpen $root) {
        $script:WorkFolderRound.Enqueue(@{ path=[string]$root })
        # The titles whose folders stayed in the data folder when the place for the titles was set.
        if (-not (Test-SameFolder $root $script:StoreRoot)) { $script:WorkFolderRound.Enqueue(@{ path=[string]$script:StoreRoot }) }
      }
    }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $first = $true
    # One folder at least each time, then more while there is time.
    while ($script:WorkFolderRound.Count -gt 0 -and ($first -or $watch.ElapsedMilliseconds -lt $milliseconds)) {
      $first = $false
      $item = $script:WorkFolderRound.Dequeue()
      if ($item.bug) { [void](Test-WorkFolderBug ([string]$item.path)); continue }
      Reset-WorkFolderScans 'kept'
      $scan = Get-WorkFolderScan ([string]$item.path) -List
      foreach ($mark in @($scan.claimed.Keys)) {
        $kind = ([string]$mark).Split('|')[0]
        foreach ($name in @($scan.claimed[$mark])) {
          $child = [IO.Path]::Combine([string]$item.path, [string]$name)
          if ($kind -eq 'LanguageRow') { $script:WorkFolderRound.Enqueue(@{ path=[IO.Path]::Combine($child, $script:WorkFolderBugName); bug=$true }) }
          elseif ($kind -in @('Title', 'Version', 'Task')) { $script:WorkFolderRound.Enqueue(@{ path=$child }) }
        }
      }
    }
  } catch { $script:WorkFolderRound = New-Object System.Collections.Queue }
  if ($script:WorkFolderRound.Count -eq 0) {
    $script:WorkFolderRound = $null
    $script:WorkFolderRoundClock = [Diagnostics.Stopwatch]::StartNew()
    return $false
  }
  return $true
}

# The rows from the title down to the given row, each with the name its folder is given.
function Get-WorkFolderChain($state, [string]$entity, [string]$id) {
  $chain = @()
  $kind = $entity
  $currentId = $id
  while ($kind) {
    $entry = if ($script:StoreHierarchy.ContainsKey($kind) -and $state.records[$kind]) { $state.records[$kind][$currentId] } else { $null }
    if (-not $entry) { throw 'BAD_REQUEST:The row was not found' }
    $name = [string]$entry.record.name
    if ($kind -eq 'LanguageRow') {
      $option = if ($state.records.LanguageOption) { $state.records.LanguageOption[[string]$entry.record.languageOptionId] } else { $null }
      $name = if ($option) { [string]$option.record.label } else { '' }
    }
    $chain = @(,@{ entity=$kind; id=[string]$entry.record.id; name=$name; titleId=[string]$entry.titleId }) + $chain
    $above = $script:StoreHierarchy[$kind]
    if (-not $above.parent) { break }
    $currentId = [string]$entry.record[$above.parentKey]
    $kind = [string]$above.parent
  }
  return ,$chain
}

# A name for a new folder in a parent: the wanted one, or the first "name (2)", "name (3)" that
# no folder has. A folder of the wanted name that no row claims is taken (takeUnclaimed).
function Get-FreeWorkFolderName($scan, [string]$wanted, [bool]$takeUnclaimed) {
  $name = $wanted
  $number = 1
  while ($scan.names.ContainsKey($name.ToLowerInvariant()) -and -not ($takeUnclaimed -and $number -eq 1 -and -not $scan.names[$name.ToLowerInvariant()])) {
    $number++
    $name = "$wanted ($number)"
  }
  return $name
}

# Where the folder of a row is. state: ok, missing (the row or a row above it has no folder yet;
# level says which) or duplicate (two folders claim the same row; paths names them). stale: the
# folder still carries an older name of the row. With -Create the folders that are missing are made.
function Resolve-WorkFolder($state, [string]$entity, [string]$id, [switch]$Create) {
  $found = Resolve-WorkFolderPass $state $entity $id ([bool]$Create)
  if ($found.state -eq 'gone') {
    # A folder that was read to be there is not: someone renamed, moved or removed it since it
    # was read. What is kept of the folders on the way is forgotten, and they are read once more.
    foreach ($walked in @($found.walked)) {
      $script:WorkFolderScans.Remove(([string]$walked).ToLowerInvariant())
      $script:WorkFolderLooked.Remove(([string]$walked).ToLowerInvariant())
    }
    $found = Resolve-WorkFolderPass $state $entity $id ([bool]$Create)
    if ($found.state -eq 'gone') { $found.state = 'missing' }
  }
  return $found
}

# One go at it. state may also be gone: a folder on the way is not where it was read to be
# (walked: the folders that were gone through).
function Resolve-WorkFolderPass($state, [string]$entity, [string]$id, [bool]$Create) {
  $chain = Get-WorkFolderChain $state $entity $id
  $root = Get-WorkFolderRoot $state
  if (-not (Test-WorkFolderRootOpen $root)) { throw 'CONFLICT:The folder for the titles cannot be opened from this PC' }
  $path = $root
  $result = @{ state='ok'; path=''; stale=$false; created=0; level=''; wanted=''; paths=@(); titleId=[string]$chain[0].titleId; walked=@() }
  $top = $true
  foreach ($step in $chain) {
    $key = "$($step.entity)|$($step.id.ToLowerInvariant())"
    $scan = Get-WorkFolderScan $path
    $result.walked += $path
    $wanted = ConvertTo-WorkFolderName $step.name
    # Assigned, not chosen by an expression: a list of one name would come out as that one name.
    $owned = @()
    if ($scan.claimed.ContainsKey($key)) { $owned = @($scan.claimed[$key]) }
    # What is kept says that the row has no folder here. The folder is listed before that is
    # believed, and before a folder is made in it: another PC may have made it since.
    if ($owned.Count -eq 0 -and -not $script:WorkFolderLooked.ContainsKey($path.ToLowerInvariant())) {
      $scan = Get-WorkFolderScan $path -List
      if ($scan.claimed.ContainsKey($key)) { $owned = @($scan.claimed[$key]) }
    }
    # The folder of the row above is not where it was read to be.
    if (-not $top -and -not $scan.there) { $result.state = 'gone'; return $result }
    $top = $false
    # A title whose folder stayed in the data folder when the place for the titles was set (it
    # could not be moved then) is still found there, until it has a folder in the new place.
    if ($owned.Count -eq 0 -and $step.entity -eq 'Title' -and -not (Test-SameFolder $root $script:StoreRoot)) {
      $inData = Get-WorkFolderScan $script:StoreRoot
      if ($inData.claimed.ContainsKey($key)) {
        $path = [string]$script:StoreRoot
        $scan = $inData
        $owned = @($inData.claimed[$key])
      }
    }
    $result.level = [string]$step.entity
    $result.wanted = $wanted
    if ($owned.Count -gt 1) {
      $result.state = 'duplicate'
      $result.paths = @($owned | ForEach-Object { [IO.Path]::Combine($path, $_) })
      return $result
    }
    if ($owned.Count -eq 1) { $folderName = [string]$owned[0] }
    else {
      if (-not $Create) { $result.state = 'missing'; return $result }
      # Another PC may make a folder of the same name at the same moment; the marker that is
      # there first keeps the folder, and this row takes the next name.
      for ($attempt = 0; $attempt -lt 50; $attempt++) {
        $folderName = Get-FreeWorkFolderName $scan $wanted ($attempt -eq 0)
        $full = [IO.Path]::Combine($path, $folderName)
        $lower = $folderName.ToLowerInvariant()
        # A name that was not in the list is a folder made here: it gets its marker at once,
        # and nothing is in it yet. A folder that was there (one no row claims) is looked at first.
        $fresh = -not $scan.names.ContainsKey($lower)
        [IO.Directory]::CreateDirectory($full) | Out-Null
        $there = $null
        if ($fresh -and (New-WorkFolderMarker $full $step.entity $step.id)) { $there = $key }
        else {
          $fresh = $false
          $there = Read-WorkFolderMarker $full
          if (-not $there) { Write-WorkFolderMarker $full $step.entity $step.id; $there = $key }
        }
        $scan.names[$lower] = [string]$there
        $scan.made[$lower] = [long]0
        if ($there -eq $key) {
          if ($fresh) {
            $script:WorkFolderScans[$full.ToLowerInvariant()] = @{ claimed=@{}; names=@{}; made=@{}; there=$true; clock=[Diagnostics.Stopwatch]::StartNew() }
            $script:WorkFolderLooked[$full.ToLowerInvariant()] = $true
          }
          break
        }
      }
      # What was listed of this folder is kept up to date, so making many folders in one go
      # (the rows below a row, every row of a data folder) lists each folder once.
      $scan.claimed[$key] = @($folderName)
      $result.created++
    }
    $path = [IO.Path]::Combine($path, $folderName)
    $result.stale = -not ($folderName -eq $wanted -or $folderName -match ('^' + [regex]::Escape($wanted) + ' \(\d+\)$'))
  }
  $result.path = $path
  return $result
}

# After a row was renamed: its folder takes the new name. When that cannot be done (a file in it
# is open somewhere) the folder keeps its old name and is still found by its marker.
function Sync-WorkFolderName($state, [string]$entity, [string]$id) {
  $found = Resolve-WorkFolder $state $entity $id
  if ($found.state -ne 'ok' -or -not $found.stale) { return }
  $parent = [IO.Path]::GetDirectoryName($found.path)
  $name = Get-FreeWorkFolderName (Get-WorkFolderScan $parent) ([string]$found.wanted) $false
  try { [IO.Directory]::Move($found.path, [IO.Path]::Combine($parent, $name)) } catch { }
  # What was read of the folder under its old name, and of the folder it sits in, is read again.
  Clear-WorkFolderScans ([string]$found.path)
  $script:WorkFolderScans.Remove($parent.ToLowerInvariant())
  $script:WorkFolderLooked.Remove($parent.ToLowerInvariant())
}

# Makes the folders of a row and of every row below it that is in use (not archived), with "BUG"
# inside the folder of each language row. Folders that are there are left as they are. Gives
# back how many rows got something made, how many had it all, and the rows it could not be done for.
function Add-WorkFolderTree($state, [string]$entity, [string]$id) {
  $made = 0
  $kept = 0
  $problems = @()
  foreach ($item in (Get-RecordTree $state $entity $id $false)) {
    $rowId = [string]$item.entry.record.id
    try {
      $found = Resolve-WorkFolder $state ([string]$item.entity) $rowId -Create
      if ($found.state -ne 'ok') { $problems += ,@{ entity=[string]$item.entity; id=$rowId; reason='duplicate'; paths=@($found.paths) }; continue }
      $before = $found.created
      if ($item.entity -eq 'LanguageRow') {
        $bug = [IO.Path]::Combine([string]$found.path, $script:WorkFolderBugName)
        if ($found.created -gt 0) {
          # The folder of the row was made just now, so nothing is in it yet.
          [IO.Directory]::CreateDirectory($bug) | Out-Null
          Set-WorkFolderBugSeen $bug $true
          $before++
        } elseif (-not (Test-WorkFolderBug $bug)) {
          # Nothing is made inside a folder that is not where it was read to be (making "BUG"
          # would make that folder again under its old name): it is read anew the next time.
          if (-not [IO.Directory]::Exists([string]$found.path)) {
            Clear-WorkFolderScans ([IO.Path]::GetDirectoryName([string]$found.path))
            throw 'The folder is not where it was read to be'
          }
          [IO.Directory]::CreateDirectory($bug) | Out-Null
          Set-WorkFolderBugSeen $bug $true
          $before++
        }
      }
      if ($before -gt 0) { $made++ } else { $kept++ }
    } catch {
      $problems += ,@{ entity=[string]$item.entity; id=$rowId; reason='failed'; paths=@() }
    }
  }
  return @{ made=$made; kept=$kept; problems=$problems }
}

# Whether a row or a row above it is archived; such a row gets no folder of its own accord.
function Test-WorkFolderArchived($state, [string]$entity, [string]$id) {
  foreach ($step in (Get-WorkFolderChain $state $entity $id)) {
    if ($state.records[[string]$step.entity][[string]$step.id].record.archivedAt) { return $true }
  }
  return $false
}

# After a row was made (saved for the first time, copied, imported): it gets its folder, and so
# do the rows below it. Never fails what made the row.
function Add-WorkFoldersForRow([string]$entity, [string]$id) {
  try {
    if (-not $script:StoreHierarchy.ContainsKey($entity) -or -not $id) { return }
    Reset-WorkFolderScans 'kept'
    $state = Get-StoreState
    if (Test-WorkFolderArchived $state $entity $id) { return }
    Add-WorkFolderTree $state $entity $id | Out-Null
  } catch { }
}

# Every row in use that has no folder yet gets one. Gives back the number of rows it could not be done for.
function Add-MissingWorkFolders {
  Reset-WorkFolderScans 'kept'
  $state = Get-StoreState
  $failed = 0
  if (-not $state.records.Title) { return $failed }
  foreach ($entry in @($state.records.Title.Values)) {
    if ($entry.record.archivedAt) { continue }
    $failed += @((Add-WorkFolderTree $state 'Title' ([string]$entry.record.id)).problems).Count
  }
  return $failed
}

# The folders that sit under "files" (folder template 1) go into the data folder itself. A folder
# that cannot be moved now (a file in it is open) stays, and so does anything else people put
# there. Gives back how many folders of titles stayed behind.
function Move-LegacyWorkFolders {
  $legacy = [IO.Path]::Combine($script:StoreRoot, $script:WorkFolderLegacyRootName)
  if (-not [IO.Directory]::Exists($legacy)) { return 0 }
  $left = @(Move-TitleFolders $legacy $script:StoreRoot).Count
  # The folder goes once nothing is left in it.
  try { [IO.Directory]::Delete($legacy) } catch { }
  return $left
}

# The folders of titles that sit in one folder go into another. A title that has a folder there
# already keeps that one; a folder that cannot be moved (another drive, a file in it is open)
# stays. Folders that are not folders of titles of this workspace are left alone. Gives back
# the paths of the folders of titles that stayed.
function Move-TitleFolders([string]$from, [string]$to) {
  # Given back as it is (nothing when no folder stayed); the caller gathers it with @().
  $stayed = @()
  if (-not [IO.Directory]::Exists($from) -or (Test-SameFolder $from $to)) { return $stayed }
  Reset-WorkFolderScans 'anew' -Forget
  $there = Get-WorkFolderScan $to
  $workspaceId = [string]$script:StoreManifest.workspaceId
  foreach ($folder in ([IO.DirectoryInfo]$from).GetDirectories()) {
    $mark = [string](Read-WorkFolderMarker $folder.FullName)
    if (-not $mark.StartsWith('Title|')) { continue }
    # The marker says which workspace made the folder; a folder of another workspace is not ours to move.
    try {
      $owner = [string](ConvertFrom-Json -InputObject ([IO.File]::ReadAllText([IO.Path]::Combine($folder.FullName, $script:WorkFolderMarker)))).workspaceId
    } catch { $owner = '' }
    if ($owner -and $owner -ne $workspaceId) { continue }
    if ($there.claimed.ContainsKey($mark)) { $stayed += $folder.FullName; continue }
    $name = Get-FreeWorkFolderName $there $folder.Name $false
    try {
      [IO.Directory]::Move($folder.FullName, [IO.Path]::Combine($to, $name))
      $there.names[$name.ToLowerInvariant()] = $mark
      $there.claimed[$mark] = @($name)
    } catch { $stayed += $folder.FullName }
  }
  Reset-WorkFolderScans 'anew' -Forget
  return $stayed
}

# After the place for the titles was changed in the settings: the folders of the titles go from
# the old place to the new one. Gives back how many went and the paths of those that stayed.
function Move-WorkFoldersToRoot([string]$from, [string]$to) {
  if (Test-SameFolder $from $to) { return @{ moved=0; left=@() } }
  $before = 0
  if ([IO.Directory]::Exists($from)) {
    foreach ($folder in ([IO.DirectoryInfo]$from).GetDirectories()) {
      if (([string](Read-WorkFolderMarker $folder.FullName)).StartsWith('Title|')) { $before++ }
    }
  }
  $script:WorkFolderRootCheck = $null
  $left = @()
  try { $left = @(Move-TitleFolders $from $to) } catch { }
  $after = 0
  if ([IO.Directory]::Exists($from)) {
    foreach ($folder in ([IO.DirectoryInfo]$from).GetDirectories()) {
      if (([string](Read-WorkFolderMarker $folder.FullName)).StartsWith('Title|')) { $after++ }
    }
  }
  return @{ moved=($before - $after); left=$left }
}

# Called when a data folder is opened. Brings the folders of an older layout over and, once for
# a data folder, makes the folders of the rows that are there already. From then on a row gets
# its folder when it is made, and a folder that someone took away is not made again.
function Update-WorkFolderLayout {
  $left = Move-LegacyWorkFolders
  $done = [IO.Path]::Combine($script:StoreRoot, $script:StoreTitlesFolder, $script:WorkFolderLayoutFile)
  if ([IO.File]::Exists($done) -or $left -gt 0) { return }
  $failed = Add-MissingWorkFolders
  if ($failed -eq 0) {
    $json = ConvertTo-Json -InputObject @{ foldersMadeAt=[DateTime]::UtcNow.ToString('o') } -Compress
    [IO.File]::WriteAllText($done, $json, (New-Object System.Text.UTF8Encoding($false)))
  }
}

# After a save: a row that is new gets its folder, a row that came back from the archive gets
# the folders it has not got, and the folders whose names follow what was saved are renamed.
# Never fails the save.
function Sync-WorkFoldersAfterSave($request, $saved) {
  try {
    $entity = [string]$request.entity
    $data = $request.data
    if (-not $saved -or -not $saved.record) { return }
    if (-not $request.baseEventId) { Add-WorkFoldersForRow $entity ([string]$saved.record.id); return }
    $has = { param($key) ($data -is [System.Collections.IDictionary] -and $data.Contains($key)) -or ($data -is [pscustomobject] -and $data.PSObject.Properties[$key]) }
    if ($script:StoreHierarchy.ContainsKey($entity) -and (& $has 'archivedAt') -and -not $saved.record.archivedAt) {
      Add-WorkFoldersForRow $entity ([string]$saved.record.id)
    }
    # Only a name that changed has anything to do with the folders; any other save ends here.
    $renamed = ($entity -in @('Title', 'Version', 'Task') -and (& $has 'name')) -or ($entity -eq 'LanguageRow' -and (& $has 'languageOptionId')) -or
      ($entity -eq 'LanguageOption' -and (& $has 'label'))
    if (-not $renamed) { return }
    Reset-WorkFolderScans 'anew'
    $state = Get-StoreState
    if ($entity -in @('Title', 'Version', 'Task') -and (& $has 'name')) { Sync-WorkFolderName $state $entity ([string]$saved.record.id) }
    elseif ($entity -eq 'LanguageRow' -and (& $has 'languageOptionId')) { Sync-WorkFolderName $state 'LanguageRow' ([string]$saved.record.id) }
    elseif ($entity -eq 'LanguageOption' -and (& $has 'label') -and $state.records.LanguageRow) {
      foreach ($entry in @($state.records.LanguageRow.Values)) {
        if ([string]$entry.record.languageOptionId -eq [string]$saved.record.id) { Sync-WorkFolderName $state 'LanguageRow' ([string]$entry.record.id) }
      }
    }
  } catch { }
}

# After a row went under another row: its folder goes into the folder of the new row above it.
# before: where the folder was. Gives back the path of a folder that could not be moved, or ''.
function Move-WorkFolderAfterMove([string]$before, [string]$entity, [string]$id) {
  if (-not $before -or -not [IO.Directory]::Exists($before)) { return '' }
  try {
    Reset-WorkFolderScans 'anew'
    $state = Get-StoreState
    $chain = Get-WorkFolderChain $state $entity $id
    if ($chain.Count -lt 2) { return '' }
    $above = $chain[$chain.Count - 2]
    $parent = Resolve-WorkFolder $state ([string]$above.entity) ([string]$above.id) -Create
    if ($parent.state -ne 'ok') { return $before }
    if ([string]::Equals([IO.Path]::GetDirectoryName($before), [string]$parent.path, [StringComparison]::OrdinalIgnoreCase)) {
      Sync-WorkFolderName $state $entity $id
      return ''
    }
    $name = Get-FreeWorkFolderName (Get-WorkFolderScan ([string]$parent.path)) (ConvertTo-WorkFolderName ([string]$chain[$chain.Count - 1].name)) $false
    [IO.Directory]::Move($before, [IO.Path]::Combine([string]$parent.path, $name))
    # What was read of the folder where it was, of the folder it sat in and of the one it sits in now is read again.
    Clear-WorkFolderScans $before
    foreach ($changed in @([IO.Path]::GetDirectoryName($before), [string]$parent.path)) {
      $script:WorkFolderScans.Remove($changed.ToLowerInvariant())
      $script:WorkFolderLooked.Remove($changed.ToLowerInvariant())
    }
    return ''
  } catch { return $before }
}

# The folder of a row as it is now, without making anything; '' when it has none that can be told.
function Get-WorkFolderPath([string]$entity, [string]$id) {
  try {
    Reset-WorkFolderScans 'anew'
    $found = Resolve-WorkFolder (Get-StoreState) $entity $id
    if ($found.state -eq 'ok') { return [string]$found.path }
  } catch { }
  return ''
}

function Get-WorkFolderMember($state, [string]$memberId) {
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
}

# What the screen is told about the folder of a row.
function ConvertTo-WorkFolderAnswer($found, [string]$entity) {
  $answer = @{ state=[string]$found.state; path=[string]$found.path; stale=[bool]$found.stale; level=[string]$found.level;
    paths=@($found.paths); bug=$false }
  if ($found.state -eq 'ok' -and $entity -eq 'LanguageRow') {
    # Asked for now: this is what a person is shown.
    $bug = [IO.Path]::Combine([string]$found.path, $script:WorkFolderBugName)
    $answer.bug = [IO.Directory]::Exists($bug)
    Set-WorkFolderBugSeen $bug ([bool]$answer.bug)
  }
  return $answer
}

# GET /api/work-folders: where the folder of a row is, for whoever sees the row.
function Get-WorkFolder($query) {
  $query = ConvertTo-Plain $query
  $state = Get-StoreState
  Get-WorkFolderMember $state ([string]$query.memberId)
  Reset-WorkFolderScans 'anew'
  $found = Resolve-WorkFolder $state ([string]$query.entity) ([string]$query.id)
  if (-not (Get-VisibleTitleIds $state ([string]$query.memberId) 'view').Contains([string]$found.titleId)) { throw 'BAD_REQUEST:The row was not found' }
  return (ConvertTo-WorkFolderAnswer $found ([string]$query.entity))
}

# Whether the member may make folders for a row: those who can edit its title.
function Test-WorkFolderWriter($state, [string]$memberId, [string]$titleId) {
  return (Get-VisibleTitleIds $state $memberId 'edit').Contains($titleId)
}

# POST /api/work-folders/open: shows the folder of a row in Explorer. A folder that is not there
# yet is made first (with "BUG" inside it for a language row), by those who can edit the row.
function Open-WorkFolder($payload) {
  $payload = ConvertTo-Plain $payload
  $memberId = [string]$payload.memberId
  $entity = [string]$payload.entity
  $id = [string]$payload.id
  $state = Get-StoreState
  Get-WorkFolderMember $state $memberId
  Reset-WorkFolderScans 'anew'
  $found = Resolve-WorkFolder $state $entity $id
  if (-not (Get-VisibleTitleIds $state $memberId 'view').Contains([string]$found.titleId)) { throw 'BAD_REQUEST:The row was not found' }
  $created = $false
  if ($found.state -eq 'duplicate') { throw 'CONFLICT:Two folders belong to the same row' }
  if ($found.state -eq 'missing') {
    if (-not (Test-WorkFolderWriter $state $memberId ([string]$found.titleId))) { throw 'FORBIDDEN:This account can only view' }
    $found = Resolve-WorkFolder $state $entity $id -Create
    if ($found.state -ne 'ok') { throw 'CONFLICT:Two folders belong to the same row' }
    if ($entity -eq 'LanguageRow') {
      $bug = [IO.Path]::Combine([string]$found.path, $script:WorkFolderBugName)
      [IO.Directory]::CreateDirectory($bug) | Out-Null
      Set-WorkFolderBugSeen $bug $true
    }
    $created = $true
  }
  $opened = $false
  if ($script:WorkFolderOpen) {
    try { Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + [string]$found.path + '"'); $opened = $true } catch { }
  }
  $answer = ConvertTo-WorkFolderAnswer $found $entity
  $answer.created = $created
  $answer.opened = $opened
  return $answer
}

# POST /api/work-folders/create: makes the folders of a row and of every row below it that is in
# use, with "BUG" inside the folder of each language row. Folders that are there are left as they
# are. Without a row it does so for every title (the button of the data folder settings).
function New-WorkFolders($payload) {
  $payload = ConvertTo-Plain $payload
  $memberId = [string]$payload.memberId
  $entity = [string]$payload.entity
  $id = [string]$payload.id
  $state = Get-StoreState
  Get-WorkFolderMember $state $memberId
  Reset-WorkFolderScans 'anew'
  if (-not $entity) {
    # Without a row: every title the member can edit that is in use, with everything below it.
    # This is how folders that someone took away are made again in one go.
    if (Test-MemberViewer $state $memberId) { throw 'FORBIDDEN:This account can only view' }
    $editable = Get-VisibleTitleIds $state $memberId 'edit'
    $all = @{ made=0; kept=0; problems=@(); path=[string]$script:StoreRoot }
    if ($state.records.Title) {
      foreach ($entry in @($state.records.Title.Values)) {
        if ($entry.record.archivedAt -or -not $editable.Contains([string]$entry.record.id)) { continue }
        $done = Add-WorkFolderTree $state 'Title' ([string]$entry.record.id)
        $all.made += $done.made
        $all.kept += $done.kept
        $all.problems += @($done.problems)
      }
    }
    return $all
  }
  $top = Resolve-WorkFolder $state $entity $id
  if (-not (Test-WorkFolderWriter $state $memberId ([string]$top.titleId))) { throw 'FORBIDDEN:This account can only view' }
  $done = Add-WorkFolderTree $state $entity $id
  $top = Resolve-WorkFolder $state $entity $id
  return @{ made=$done.made; kept=$done.kept; problems=$done.problems; path=[string]$top.path }
}
