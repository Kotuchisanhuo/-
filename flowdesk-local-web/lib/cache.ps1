# What this PC keeps of the operation files it has read (Schema v2 constraint local-cache).
# An operation file is written once and never changed, so what was read of it stays true: the
# text of each file is kept on this PC, and the next start reads from the data folder only the
# files that are not kept yet. From a network share that is the slow part of a start, and it
# grows with everything that was ever saved (153 files of 7.7 MB took 2.3 seconds on a NAS,
# 2026-11-21).
# The data folder stays the only original. What is kept here is never written back, is checked
# against the list of the files at every start (a file is taken from here only while its size
# and its time are what the data folder says), and can be deleted at any time: the files are
# then read from the data folder again.
# It is kept in segments: files that each hold many operation files, packed (gzip) and locked
# with the protection Windows gives the user of this PC (DPAPI), so it is not readable text on
# the disk, not for another user of the PC and not on another PC. A segment is written once;
# what is read later goes into a new segment, and when the segments have become many the small
# ones are put together.
# Beside the segments stand the records as they are now (the picture, at the end of this file):
# a start reads them, and the earlier versions, which are all the rest, come in afterwards.
# This file stands on its own (the server also loads it into the reader that runs aside while
# the app starts, lib/local.ps1), so it uses nothing of the other libraries.

$script:CacheEntropy = [Text.Encoding]::UTF8.GetBytes('FlowDeskLocal operation files, kept v1')
# How much text one segment holds at most, from how many segments on the small ones are put
# together, and what counts as small (the size of the file on the disk).
$script:CacheSegmentChars = 4MB
$script:CacheMergeFrom = 32
$script:CacheSmallBytes = 256KB
$script:CacheReady = $false

function Initialize-Cache {
  if ($script:CacheReady) { return }
  Add-Type -AssemblyName System.Security
  $script:CacheReady = $true
}

# A JSON text as tables and lists, the same as ConvertTo-Plain (lib/store.ps1) makes of what
# ConvertFrom-Json reads: the values are those the JSON reader of .NET gives (the one
# ConvertFrom-Json uses too), the tables do not tell upper from lower case in their keys. Going
# through ConvertFrom-Json and ConvertTo-Plain took ten times as long, and was most of the time
# of opening a data folder (measured 2026-11-20: 6000 operation files 13 s, 1 s this way).
# It stands in this file because the reader that runs aside while the server starts turns what
# it read into records too, before anyone asks for them (lib/local.ps1; 2026-11-21: 0.4 of the
# 0.8 seconds the first answer with data took on a NAS).
$script:StoreJsonReader = $null
function ConvertFrom-StoreJson([string]$text) {
  if ($null -eq $script:StoreJsonReader) {
    Add-Type -AssemblyName System.Web.Extensions
    $reader = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $reader.MaxJsonLength = [int]::MaxValue
    $reader.RecursionLimit = 512
    $script:StoreJsonReader = $reader
  }
  $value = $script:StoreJsonReader.DeserializeObject($text)
  if ($value -isnot [System.Collections.ICollection]) { return $value }
  # The tables of the JSON reader become the tables the app works with; its lists stay the
  # lists they are. Done in one loop over what is still to be looked through, not by a function
  # that calls itself: an operation file of an import holds hundreds of records.
  $comparer = [StringComparer]::CurrentCultureIgnoreCase
  $root = $value
  if ($value -is [System.Collections.IDictionary]) { $root = [System.Collections.Hashtable]::new($value, $comparer) }
  $pending = New-Object System.Collections.Stack
  $pending.Push(@($root, $value))
  while ($pending.Count -gt 0) {
    $pair = $pending.Pop()
    $target = $pair[0]
    $source = $pair[1]
    if ($source -is [System.Collections.IDictionary]) {
      foreach ($entry in $source.GetEnumerator()) {
        $inner = $entry.Value
        if ($inner -isnot [System.Collections.ICollection]) { continue }
        if ($inner -is [System.Collections.IDictionary]) {
          $table = [System.Collections.Hashtable]::new($inner, $comparer)
          $target[$entry.Key] = $table
          $pending.Push(@($table, $inner))
        } else { $pending.Push(@($inner, $inner)) }
      }
    } else {
      for ($index = 0; $index -lt $source.Count; $index++) {
        $inner = $source[$index]
        if ($inner -isnot [System.Collections.ICollection]) { continue }
        if ($inner -is [System.Collections.IDictionary]) {
          $table = [System.Collections.Hashtable]::new($inner, $comparer)
          $target[$index] = $table
          $pending.Push(@($table, $inner))
        } else { $pending.Push(@($inner, $inner)) }
      }
    }
  }
  if ($root -is [System.Collections.IDictionary]) { return $root }
  return ,$root
}

# The folder that keeps the files of one data folder: named by the path of the data folder, so
# nothing of the data folder has to be read to find it.
function Get-CacheFolder([string]$cacheRoot, [string]$dataRoot) {
  if (-not $cacheRoot -or -not $dataRoot) { return '' }
  $full = [IO.Path]::GetFullPath($dataRoot).TrimEnd('\', '/').ToLowerInvariant()
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($full)) } finally { $sha.Dispose() }
  $name = -join ($hash[0..9] | ForEach-Object { $_.ToString('x2') })
  return [IO.Path]::Combine([IO.Path]::GetFullPath($cacheRoot), $name)
}

# The name a file is kept under: its path below the data folder, in small letters, with "/".
# Nothing for a path that is not below the data folder or has other signs than the app writes.
function Get-CacheKey([string]$dataRoot, [string]$path) {
  $root = $dataRoot.TrimEnd('\', '/') + '\'
  if (-not $path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return '' }
  $key = $path.Substring($root.Length).Replace('\', '/').ToLowerInvariant()
  if ($key -notmatch '^[a-z0-9_./-]+$') { return '' }
  return $key
}

function Protect-CacheText([string]$text) {
  Initialize-Cache
  $plain = New-Object IO.MemoryStream
  $zip = New-Object IO.Compression.GZipStream($plain, [IO.Compression.CompressionLevel]::Fastest, $true)
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($text)
    $zip.Write($bytes, 0, $bytes.Length)
  } finally { $zip.Dispose() }
  return ,[Security.Cryptography.ProtectedData]::Protect($plain.ToArray(), $script:CacheEntropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
}

function Unprotect-CacheText([byte[]]$bytes) {
  Initialize-Cache
  $packed = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $script:CacheEntropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  $zip = New-Object IO.Compression.GZipStream((New-Object IO.MemoryStream(,$packed)), [IO.Compression.CompressionMode]::Decompress)
  $plain = New-Object IO.MemoryStream
  try { $zip.CopyTo($plain) } finally { $zip.Dispose() }
  return [Text.Encoding]::UTF8.GetString($plain.ToArray())
}

# A segment as text: the number of files it holds, then one line for each ("name<TAB>stamp"),
# then one JSON object that holds the text of every file under its name. The texts are JSON
# themselves and stand in it as they are, so reading the object gives the operations at once.
function ConvertTo-CacheSegment($entries) {
  $names = @($entries.Keys | Sort-Object)
  $text = New-Object System.Text.StringBuilder
  [void]$text.Append($names.Count).Append("`n")
  foreach ($name in $names) { [void]$text.Append($name).Append("`t").Append([string]$entries[$name].stamp).Append("`n") }
  [void]$text.Append('{')
  $first = $true
  foreach ($name in $names) {
    if (-not $first) { [void]$text.Append(',') }
    $first = $false
    [void]$text.Append('"').Append($name).Append('":').Append(([string]$entries[$name].text).Trim())
  }
  [void]$text.Append('}')
  return $text.ToString()
}

# The other way round: the stamps by name, and the JSON object as text (it is read by whoever
# needs the operations; here only the lines in front of it are).
function ConvertFrom-CacheSegment([string]$text) {
  $at = $text.IndexOf("`n")
  $count = [int]$text.Substring(0, $at)
  $index = @{}
  for ($line = 0; $line -lt $count; $line++) {
    $next = $text.IndexOf("`n", $at + 1)
    $tab = $text.IndexOf("`t", $at + 1)
    if ($next -lt 0 -or $tab -lt 0 -or $tab -gt $next) { throw 'The segment is not what it should be' }
    $index[$text.Substring($at + 1, $tab - $at - 1)] = $text.Substring($tab + 1, $next - $tab - 1)
    $at = $next
  }
  $body = $text.Substring($at + 1)
  if (-not $body.StartsWith('{') -or -not $body.EndsWith('}')) { throw 'The segment is not what it should be' }
  return @{ index=$index; body=$body }
}

# The segments of a folder, oldest first: for each its name, the stamps and the JSON object.
# A segment that cannot be read (written by another user, cut off, damaged) is left out, and
# removed where that is possible: its files are read from the data folder again.
# $except: names of segments that are not wanted (what they hold is in the picture, below).
function Read-CacheSegments([string]$folder, $except = @()) {
  $found = New-Object System.Collections.ArrayList
  if (-not $folder -or -not [IO.Directory]::Exists($folder)) { return ,$found }
  foreach ($file in @(([IO.DirectoryInfo]$folder).GetFiles('seg-*.fdc') | Sort-Object Name)) {
    if ($file.Name -in $except) { continue }
    try {
      $segment = ConvertFrom-CacheSegment (Unprotect-CacheText ([IO.File]::ReadAllBytes($file.FullName)))
      $segment.name = $file.Name
      $segment.size = $file.Length
      [void]$found.Add($segment)
    } catch {
      try { [IO.File]::Delete($file.FullName) } catch { }
    }
  }
  return ,$found
}

# Writes files as new segments. entries: name -> @{ stamp; text }. Each segment is written under
# another name first and then given its own, so a segment is there whole or not at all.
# Gives back the names that were written.
function Write-CacheSegments([string]$folder, $entries) {
  $written = New-Object System.Collections.ArrayList
  if (-not $folder -or -not $entries -or $entries.Count -eq 0) { return ,$written }
  [IO.Directory]::CreateDirectory($folder) | Out-Null
  $part = @{}
  $chars = 0
  $names = @($entries.Keys | Sort-Object)
  for ($at = 0; $at -lt $names.Count; $at++) {
    $name = [string]$names[$at]
    $part[$name] = $entries[$name]
    $chars += ([string]$entries[$name].text).Length
    if ($chars -lt $script:CacheSegmentChars -and $at -lt $names.Count - 1) { continue }
    $bytes = Protect-CacheText (ConvertTo-CacheSegment $part)
    $stem = 'seg-{0:d19}-{1}' -f [DateTime]::UtcNow.Ticks, [guid]::NewGuid().ToString('N').Substring(0, 8)
    $pending = [IO.Path]::Combine($folder, $stem + '.tmp')
    [IO.File]::WriteAllBytes($pending, $bytes)
    [IO.File]::Move($pending, [IO.Path]::Combine($folder, $stem + '.fdc'))
    foreach ($done in @($part.Keys)) { [void]$written.Add([string]$done) }
    $part = @{}
    $chars = 0
  }
  return ,$written
}

# When the segments have become many, the small ones are put together into one (what a PC reads
# day by day comes a few files at a time). The large ones stay as they are. Says how many
# segments went into the new one.
function Merge-CacheSegments([string]$folder) {
  if (-not $folder -or -not [IO.Directory]::Exists($folder)) { return 0 }
  $files = @(([IO.DirectoryInfo]$folder).GetFiles('seg-*.fdc') | Sort-Object Name)
  if ($files.Count -lt $script:CacheMergeFrom) { return 0 }
  if (@($files | Where-Object { $_.Length -le $script:CacheSmallBytes }).Count -lt 2) { return 0 }
  # Where two segments hold the same file, the later segment is the one that counts (they are
  # read oldest first). The new segment will be the latest of all, so only segments go into it
  # that hold nothing a later segment holds too: what they hold is the newest there is of it.
  $read = New-Object System.Collections.ArrayList
  $holder = @{}
  foreach ($file in $files) {
    $segment = $null
    try { $segment = ConvertFrom-CacheSegment (Unprotect-CacheText ([IO.File]::ReadAllBytes($file.FullName))) }
    catch { try { [IO.File]::Delete($file.FullName) } catch { } }
    if (-not $segment) { continue }
    $segment.file = $file
    [void]$read.Add($segment)
    foreach ($name in @($segment.index.Keys)) { $holder[$name] = $file.Name }
  }
  $index = @{}
  $bodies = New-Object System.Collections.ArrayList
  $merged = New-Object System.Collections.ArrayList
  foreach ($segment in $read) {
    if ($segment.file.Length -gt $script:CacheSmallBytes) { continue }
    $newest = $true
    foreach ($name in @($segment.index.Keys)) { if ($holder[$name] -ne $segment.file.Name) { $newest = $false; break } }
    if (-not $newest) { continue }
    foreach ($name in @($segment.index.Keys)) { $index[$name] = $segment.index[$name] }
    if ($segment.body.Length -gt 2) { [void]$bodies.Add($segment.body.Substring(1, $segment.body.Length - 2)) }
    [void]$merged.Add($segment.file)
  }
  if ($merged.Count -lt 2) { return 0 }
  $text = New-Object System.Text.StringBuilder
  $names = @($index.Keys | Sort-Object)
  [void]$text.Append($names.Count).Append("`n")
  foreach ($name in $names) { [void]$text.Append($name).Append("`t").Append([string]$index[$name]).Append("`n") }
  [void]$text.Append('{').Append(($bodies -join ',')).Append('}')
  $bytes = Protect-CacheText $text.ToString()
  $stem = 'seg-{0:d19}-{1}' -f [DateTime]::UtcNow.Ticks, [guid]::NewGuid().ToString('N').Substring(0, 8)
  $pending = [IO.Path]::Combine($folder, $stem + '.tmp')
  [IO.File]::WriteAllBytes($pending, $bytes)
  [IO.File]::Move($pending, [IO.Path]::Combine($folder, $stem + '.fdc'))
  foreach ($file in $merged) { try { [IO.File]::Delete($file.FullName) } catch { } }
  return $merged.Count
}

# ---- the picture: the records as they are now -----------------------------------------------------
# Every save writes the whole record again, so the operation files hold each record as often as it
# was saved. After a year of ten people that is 68,000 versions of 13,000 records (84 MB of text),
# and turning all of them into records took 10 of the 12 seconds of a start, although nothing but
# the last version of each is shown (2026-12-16). The picture is one file that holds only those:
#   files     the operation files it was made from, each with one number for its size and time
#   segments  the segments there were then; what came later is in other ones
#   rows      of each record the version that holds now. Of a record that two people saved at the
#             same time (it has several newest versions) all versions, to be put together again.
# It says nothing the operation files do not say. It is taken only while every file it was made
# from is in the data folder as it was; the files that came later are added to it, so what a
# start shows is always what the data folder holds. Packed and locked as the segments are.

# Below this many operation files there is none: reading them all takes a moment.
$script:CachePictureFrom = 500

# Which app wrote a picture: one of another version may read the records in another way, and
# makes its own.
function Get-CachePictureMark {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $marks = foreach ($name in @('cache.ps1', 'store.ps1')) {
      [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes([IO.Path]::Combine($PSScriptRoot, $name))))
    }
  } finally { $sha.Dispose() }
  return ($marks -join '|').Replace('-', '')
}

# Adds one version to the rows as a list of plain values. What comes out of a function, a pipe
# or New-Object of PowerShell may be wrapped, and the JSON writer of .NET cannot write the
# wrapping: the rows are a list of arrays, and each value is put into its array as what it is.
function Add-PictureRow([System.Collections.Generic.List[object[]]]$rows, $version, [bool]$deleted, [string]$entity) {
  $parents = [object[]]::new(@($version.parents).Count)
  $at = 0
  foreach ($parentId in @($version.parents)) { if ($null -ne $parentId) { $parents[$at] = [string]$parentId }; $at++ }
  $row = [object[]]::new(10)
  $row[0] = [string]$version.recordId
  $row[1] = [string]$version.eventId
  $row[2] = $parents
  if ($null -ne $version.titleId) { $row[3] = [string]$version.titleId }
  $row[4] = [string]$version.occurredAt
  if ($null -ne $version.actorMemberId) { $row[5] = [string]$version.actorMemberId }
  $row[6] = [string]$version.origin
  $row[7] = [System.Collections.Hashtable]$version.record
  $row[8] = $deleted
  if ($entity) { $row[9] = $entity }
  $rows.Add($row)
}

# Writes the picture and removes the ones before it. $given: files (path -> number), segments
# (names), records, deleted and history (as the state has them, lib/store.ps1). Only reads what
# it is given, so it can run aside while the server goes on. Says how many records it wrote.
function Write-CachePicture([string]$folder, $given) {
  # Anything that goes wrong ends it: there is then no picture, and never half of one.
  $ErrorActionPreference = 'Stop'
  Initialize-Cache
  Add-Type -AssemblyName System.Web.Extensions
  $writer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
  $writer.MaxJsonLength = [int]::MaxValue
  $writer.RecursionLimit = 512
  $sets = @{}
  $several = [System.Collections.Generic.List[object[]]]::new()
  $count = 0
  foreach ($key in @($given.history.Keys)) {
    $versions = @($given.history[$key])
    if ($versions.Count -eq 0) { continue }
    $entity = [string]$versions[0].entity
    $entry = $null
    $deleted = $given.deleted.ContainsKey($key)
    if ($deleted) { $entry = $given.deleted[$key] }
    elseif ($given.records.ContainsKey($entity)) { $entry = $given.records[$entity][[string]$versions[0].recordId] }
    $current = $null
    if ($entry -and -not $entry.ContainsKey('headEventIds')) {
      foreach ($version in $versions) { if ($version.eventId -eq $entry.headEventId) { $current = $version; break } }
    }
    $count++
    if (-not $current) {
      foreach ($version in $versions) { Add-PictureRow $several $version $false $entity }
      continue
    }
    if (-not $sets.ContainsKey($entity)) { $sets[$entity] = [System.Collections.Generic.List[object[]]]::new() }
    Add-PictureRow $sets[$entity] $current $deleted ''
  }
  # One line of JSON each: which app wrote it, the segments, the files, the rows of each entity,
  # and the records with several newest versions.
  $text = New-Object System.Text.StringBuilder
  [void]$text.Append((Get-CachePictureMark)).Append("`n")
  $writer.Serialize([string[]]@($given.segments), $text)
  [void]$text.Append("`n")
  $writer.Serialize($given.files, $text)
  foreach ($entity in @($sets.Keys | Sort-Object)) {
    [void]$text.Append("`n")
    $writer.Serialize(@{ entity=[string]$entity; rows=$sets[$entity] }, $text)
  }
  [void]$text.Append("`n")
  $writer.Serialize(@{ several=$several }, $text)
  $bytes = Protect-CacheText $text.ToString()
  $text = $null
  [IO.Directory]::CreateDirectory($folder) | Out-Null
  $earlier = @(([IO.DirectoryInfo]$folder).GetFiles('now-*.*'))
  $stem = 'now-{0:d19}-{1}' -f [DateTime]::UtcNow.Ticks, [guid]::NewGuid().ToString('N').Substring(0, 8)
  $pending = [IO.Path]::Combine($folder, $stem + '.tmp')
  [IO.File]::WriteAllBytes($pending, $bytes)
  [IO.File]::Move($pending, [IO.Path]::Combine($folder, $stem + '.fdc'))
  foreach ($file in $earlier) { try { [IO.File]::Delete($file.FullName) } catch { } }
  return $count
}

# The picture this PC keeps, as the tables of a state (lib/store.ps1): records, deleted and
# history, where the history of a record is only the version that holds now; several: the keys of
# the records that are still to be put together from their versions; files and segments as above.
# Nothing when there is none, or the one there is was written by another version of the app.
function Read-CachePicture([string]$folder) {
  if (-not $folder -or -not [IO.Directory]::Exists($folder)) { return $null }
  $file = @(([IO.DirectoryInfo]$folder).GetFiles('now-*.fdc') | Sort-Object Name | Select-Object -Last 1)[0]
  if (-not $file) { return $null }
  try {
    $lines = (Unprotect-CacheText ([IO.File]::ReadAllBytes($file.FullName))).Split("`n")
    if ($lines[0] -cne (Get-CachePictureMark)) { return $null }
    if ($lines.Count -lt 4) { throw 'The picture is not what it should be' }
    $segments = ConvertFrom-StoreJson $lines[1]
    $picture = @{ segments=[string[]]$segments; files=(ConvertFrom-StoreJson $lines[2]);
      records=@{}; deleted=@{}; history=@{}; several=(New-Object System.Collections.ArrayList) }
    for ($at = 3; $at -lt $lines.Count; $at++) {
      $set = ConvertFrom-StoreJson $lines[$at]
      $lines[$at] = $null
      if ($set.ContainsKey('several')) {
        foreach ($row in $set.several) {
          $entity = $row[9]
          $key = "$entity|$($row[0])"
          if (-not $picture.history.ContainsKey($key)) { $picture.history[$key] = @(); [void]$picture.several.Add($key) }
          $picture.history[$key] += ,@{ entity=$entity; recordId=$row[0]; eventId=$row[1]; parents=$row[2]; titleId=$row[3];
            occurredAt=$row[4]; actorMemberId=$row[5]; origin=$row[6]; record=$row[7] }
        }
        continue
      }
      $entity = $set.entity
      $table = @{}
      foreach ($row in $set.rows) {
        $key = "$entity|$($row[0])"
        $picture.history[$key] = ,@{ entity=$entity; recordId=$row[0]; eventId=$row[1]; parents=$row[2]; titleId=$row[3];
          occurredAt=$row[4]; actorMemberId=$row[5]; origin=$row[6]; record=$row[7] }
        $entry = @{ record=$row[7]; headEventId=$row[1]; titleId=$row[3] }
        if ($row[8]) { $picture.deleted[$key] = $entry } else { $table[$row[0]] = $entry }
      }
      if ($table.Count -gt 0) { $picture.records[$entity] = $table }
    }
    return $picture
  } catch {
    try { [IO.File]::Delete($file.FullName) } catch { }
    return $null
  }
}
