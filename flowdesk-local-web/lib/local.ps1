# What this PC remembers about itself, outside every data folder: the data folder that was
# open last, and the ones used before it. One file for the Windows user, beside the logins.

# Where the file is, when it is not the usual place (tests, a second copy of the app).
$script:LocalSettingsFile = $null
# Whether the data folder is remembered at all. A server started with a data folder named on
# its command line keeps to that folder and remembers nothing.
$script:RememberDataRoot = $false
$script:RecentDataRootLimit = 8

# ---- reading ahead -------------------------------------------------------------------------------
# The server starts reading the operation files of the data folder it is about to open before
# it does anything else, aside, so that the files come in while the rest of the start goes on
# (the libraries and the Schema are read, the browser window opens, the page is handed out).
# Opening the data folder then takes what was read (lib/store.ps1, Read-TextFiles). From a
# network share the files come slowly: 153 files of 7.7 MB took 2.3 of the 4.4 seconds between
# the console window and the browser window (measured on a NAS, 2026-11-21).
# Nothing here can fail a start or hold it up: the folder is not touched from the server itself
# (a share that is not connected takes long to say so), and whatever goes wrong, the files are
# read when the data folder is opened, as they were before.
# cacheFolder, library: where this PC keeps what it has read of the files, and the library that
# reads it (lib/cache.ps1). What is kept is read here too, and only the files that are not kept
# (or are no longer what was kept) are read from the data folder.
# What comes back: root (the data folder), texts (the text of each file that was read, by its
# path), parsed (the same files as records, where the library could be loaded) and cache (the
# segments that were kept, each with its records under "operations"; or nothing).
# Where this PC keeps the records as they are now (the picture, lib/cache.ps1) and every file it
# was made from is still in the data folder, that is what comes back: picture, and listed (all
# files as they were listed, with listedClock running since). The segments and the texts are
# then only those of the files that came after it; the earlier versions are read later.
$script:StoreReadAhead = $null
function Start-StoreReadAhead([string]$root, [int]$lanes = 8, [string]$cacheFolder = '', [string]$library = '') {
  try {
    $shell = [powershell]::Create()
    [void]$shell.AddScript({ param([string]$root, [int]$lanes, [string]$cacheFolder, [string]$library)
      $texts = @{}
      $full = [IO.Path]::GetFullPath($root)
      $result = @{ root=$full; texts=$texts; parsed=@{}; cache=$null; picture=$null; listed=$null; listedClock=$null }
      $kept = @{}
      $reads = $false
      if ($library) { try { . $library; $reads = $true } catch { $reads = $false } }
      $picture = $null
      if ($cacheFolder -and $reads) { try { $picture = Read-CachePicture $cacheFolder } catch { $picture = $null } }
      # The operation files that are there (hidden ones are passed over, as lib/store.ps1 does).
      $hidden = [IO.FileAttributes]::Hidden
      $listed = New-Object 'System.Collections.Generic.List[object]'
      $folders = New-Object 'System.Collections.Generic.List[string]'
      $folders.Add([IO.Path]::Combine($full, 'shared', 'operations'))
      $titles = [IO.Path]::Combine($full, '_Log')
      if ([IO.Directory]::Exists($titles)) {
        foreach ($folder in ([IO.DirectoryInfo]$titles).GetDirectories()) {
          if ($folder.Attributes -band $hidden -or $folder.Name -notmatch '^[0-9a-fA-F-]{36}$') { continue }
          $folders.Add([IO.Path]::Combine($folder.FullName, 'operations'))
        }
      }
      $clock = [Diagnostics.Stopwatch]::StartNew()
      $whole = $true
      foreach ($folder in $folders) {
        try { foreach ($file in ([IO.DirectoryInfo]$folder).GetFiles('op-*.json')) { if (-not ($file.Attributes -band $hidden)) { $listed.Add($file) } } }
        catch { $whole = $false }
      }
      $wanted = $listed
      if ($picture) {
        # The picture holds while every file it was made from is there as it was.
        $wanted = New-Object 'System.Collections.Generic.List[object]'
        $same = 0
        $files = $picture.files
        foreach ($file in $listed) {
          $mark = $files[$file.FullName]
          if ($null -eq $mark) { $wanted.Add($file) }
          elseif ($mark -eq ($file.LastWriteTimeUtc.Ticks + $file.Length)) { $same++ }
        }
        if ($whole -and $same -eq $files.Count) {
          $result.picture = $picture
          $result.listed = $listed
          $result.listedClock = $clock
        } else {
          $picture = $null
          $wanted = $listed
        }
      }
      if ($cacheFolder -and $reads) {
        try {
          $segments = if ($picture) { Read-CacheSegments $cacheFolder $picture.segments } else { Read-CacheSegments $cacheFolder }
          foreach ($segment in $segments) {
            foreach ($name in @($segment.index.Keys)) { $kept[[string]$name] = [string]$segment.index[$name] }
            # Turned into records here, aside, so that nobody waits for it later. A segment that
            # cannot be turned keeps its text, and whoever takes it over tries again.
            try {
              $operations = ConvertFrom-StoreJson ([string]$segment.body)
              if ($operations -is [System.Collections.IDictionary]) { $segment.operations = $operations; $segment.body = '' }
            } catch { }
          }
          $result.cache = $segments
        } catch { $result.cache = $null; $result.picture = $null; $result.listed = $null; $kept = @{} }
      }
      $paths = New-Object 'System.Collections.Generic.List[string]'
      foreach ($file in $wanted) {
        if ($kept.Count -gt 0) {
          $name = Get-CacheKey $full ([string]$file.FullName)
          if ($name -and $kept[$name] -eq "$($file.Length)|$($file.LastWriteTimeUtc.Ticks)") { continue }
        }
        $paths.Add($file.FullName)
      }
      if ($paths.Count -gt 0) {
        $pool = [runspacefactory]::CreateRunspacePool(1, [Math]::Max(1, $lanes))
        $pool.Open()
        try {
          $jobs = @()
          $size = [int][Math]::Ceiling($paths.Count / [Math]::Max(1, $lanes))
          for ($at = 0; $at -lt $paths.Count; $at += $size) {
            $part = [string[]]$paths.GetRange($at, [Math]::Min($size, $paths.Count - $at)).ToArray()
            $lane = [powershell]::Create()
            $lane.RunspacePool = $pool
            [void]$lane.AddScript({ param([string[]]$list)
              $encoding = New-Object System.Text.UTF8Encoding($false)
              $found = New-Object 'object[]' $list.Count
              for ($index = 0; $index -lt $list.Count; $index++) {
                try { $found[$index] = [IO.File]::ReadAllText($list[$index], $encoding) } catch { $found[$index] = $null }
              }
              ,$found }).AddArgument($part)
            $jobs += ,@{ lane=$lane; handle=$lane.BeginInvoke(); part=$part }
          }
          foreach ($job in $jobs) {
            try {
              $found = @($job.lane.EndInvoke($job.handle))[0]
              for ($index = 0; $index -lt $found.Count; $index++) { if ($null -ne $found[$index]) { $texts[$job.part[$index]] = $found[$index] } }
            } catch { } finally { $job.lane.Dispose() }
          }
        } finally { $pool.Close(); $pool.Dispose() }
        # The files that were read are turned into records here too.
        if ($reads) {
          foreach ($path in @($texts.Keys)) {
            try {
              $operation = ConvertFrom-StoreJson ([string]$texts[$path])
              if ($operation -is [System.Collections.IDictionary]) { $result.parsed[$path] = $operation }
            } catch { }
          }
        }
      }
      $result
    }).AddArgument($root).AddArgument($lanes).AddArgument($cacheFolder).AddArgument($library)
    $script:StoreReadAhead = @{ shell=$shell; handle=$shell.BeginInvoke() }
  } catch { $script:StoreReadAhead = $null }
}

# What was read ahead (see above), or nothing. It is handed out once, to whoever reads files
# first; waiting for it is given up after a while (the files are then read in the usual way).
function Complete-StoreReadAhead([int]$milliseconds = 120000) {
  $reading = $script:StoreReadAhead
  $script:StoreReadAhead = $null
  if (-not $reading) { return $null }
  try {
    if (-not $reading.handle.AsyncWaitHandle.WaitOne($milliseconds)) {
      [void]$reading.shell.BeginStop($null, $null)
      return $null
    }
    $found = @($reading.shell.EndInvoke($reading.handle))[0]
    $reading.shell.Dispose()
    if ($found -is [System.Collections.IDictionary]) { return $found }
  } catch { }
  return $null
}

function Get-LocalSettingsPath {
  if ($script:LocalSettingsFile) { return [string]$script:LocalSettingsFile }
  return (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'FlowDeskLocal\local.json')
}

# The remembered data folder and the folders used before, newest first. A file that is missing
# or cannot be read is the same as nothing remembered.
function Read-LocalSettings {
  $settings = @{ dataRoot=''; recent=@() }
  $path = Get-LocalSettingsPath
  if (-not [IO.File]::Exists($path)) { return $settings }
  try { $saved = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path)) } catch { return $settings }
  if ($saved.dataRoot -is [string]) { $settings.dataRoot = $saved.dataRoot.Trim() }
  $settings.recent = @(@($saved.recent) | Where-Object { $_ -is [string] -and $_.Trim() } | ForEach-Object { $_.Trim() })
  return $settings
}

# Remembers the data folder that was opened just now: it is the one to open at the next start,
# and it goes to the front of the folders used before. previous: the folder that was open until
# now, which is kept among them too, so that going back is a choice and not a matter of typing.
function Save-LocalDataRoot([string]$dataRoot, [string]$previous = '') {
  if (-not $script:RememberDataRoot -or -not $dataRoot) { return }
  $settings = Read-LocalSettings
  $recent = New-Object 'System.Collections.Generic.List[string]'
  foreach ($item in @($dataRoot) + @($previous | Where-Object { $_ }) + @($settings.recent)) {
    $known = $false
    foreach ($kept in $recent) { if ([string]::Equals($kept, $item, [StringComparison]::OrdinalIgnoreCase)) { $known = $true; break } }
    if (-not $known -and $recent.Count -lt $script:RecentDataRootLimit) { $recent.Add($item) }
  }
  $path = Get-LocalSettingsPath
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
  $json = ConvertTo-Json -InputObject @{ dataRoot=$dataRoot; recent=$recent.ToArray() } -Depth 4
  [IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding($false)))
}

# The folders the screen offers when another data folder is asked for.
function Get-RecentDataRoots {
  if (-not $script:RememberDataRoot) { return @() }
  return @((Read-LocalSettings).recent)
}

# The settings that travel with a copy of the app (flowdesk.config.json beside server.ps1): the
# data folder everyone who is handed this copy works in. present: the file is there; dataRoot:
# the folder it names, empty when the file cannot be read or names none.
function Read-AppConfig([string]$path) {
  $config = @{ present=$false; dataRoot='' }
  if (-not $path -or -not [IO.File]::Exists($path)) { return $config }
  $config.present = $true
  try {
    $saved = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path))
    if ($saved.dataRoot -is [string] -and [IO.Path]::IsPathRooted($saved.dataRoot.Trim())) { $config.dataRoot = $saved.dataRoot.Trim() }
  } catch { }
  return $config
}

# Why the data folder a copy is fixed to cannot be used right now, or '' when it can: the
# settings file names no folder (config), the folder cannot be reached (unreachable), or it is
# there but holds no FlowDesk data (missing). Such a folder is never made here: a copy that was
# handed out joins the data that is already there, it does not start new data.
function Test-FixedDataRoot([string]$dataRoot) {
  if (-not $dataRoot) { return 'config' }
  try {
    if (-not [IO.Directory]::Exists($dataRoot)) { return 'unreachable' }
    if (-not [IO.File]::Exists((Join-Path $dataRoot 'workspace.json'))) { return 'missing' }
  } catch { return 'unreachable' }
  return ''
}

# The data folder a server starts with: the one named on the command line, or the one
# remembered, or the usual one. remembered: the folder comes from what was remembered, so
# when it cannot be opened the usual folder is opened in its place.
function Resolve-StartDataRoot([string]$given, [string]$usual) {
  if ($given) { return @{ path=$given; remembered=$false } }
  $last = [string](Read-LocalSettings).dataRoot
  if ($last -and -not [string]::Equals($last, $usual, [StringComparison]::OrdinalIgnoreCase)) { return @{ path=$last; remembered=$true } }
  return @{ path=$usual; remembered=$false }
}
