param(
  [ValidateRange(1,65535)][int]$Port = 8765,
  [string]$DataRoot = '',
  [switch]$NoBrowser,
  [switch]$NoListen,
  # Recovery mode (Schema v2 constraint member-login): members are chosen on the screen whatever
  # the workspace says, and an administrator may set anyone's initial password, their own included.
  [switch]$Recovery,
  # Where this PC keeps its logins. Left out, the file sits beside the default data folder; a
  # second copy of the app run for trying things out is given a file of its own.
  [string]$SessionFile = '',
  # Where this PC remembers the data folder it opened last. Left out, the file sits beside the
  # default data folder, and it is used only when no data folder is named above.
  [string]$SettingsFile = '',
  # The settings that travel with this copy of the app: the data folder everyone who is handed
  # the copy works in. Left out, it is flowdesk.config.json beside this file, if there is one.
  [string]$ConfigFile = '',
  # Where this PC keeps what it has read of the operation files (lib/cache.ps1, Schema v2
  # constraint local-cache). Left out, it is kept beside the default data folder; a server that
  # is told its data folder above keeps nothing, unless it is also told where.
  [string]$CacheFolder = ''
)

$ErrorActionPreference = 'Stop'
$script:AppRoot = $PSScriptRoot
. (Join-Path $script:AppRoot 'lib/local.ps1')
. (Join-Path $script:AppRoot 'lib/cache.ps1')
if ($SettingsFile) { $script:LocalSettingsFile = [IO.Path]::GetFullPath($SettingsFile) }
# A copy that carries a settings file is fixed to the data folder the file names: it opens that
# folder and no other, remembers nothing, and when the folder cannot be used it says so instead
# of opening data of its own (where the person would be asked to make themselves administrator).
# A data folder named on the command line comes before the file.
$script:FixedDataRoot = $false
$script:FixedDataRootPath = ''
# Why the fixed folder is not open: '' when it is, else config, unreachable or missing.
$script:DataRootProblem = ''
if (-not $DataRoot) {
  $appConfig = Read-AppConfig $(if ($ConfigFile) { [IO.Path]::GetFullPath($ConfigFile) } else { Join-Path $script:AppRoot 'flowdesk.config.json' })
  if ($appConfig.present) {
    $script:FixedDataRoot = $true
    $script:FixedDataRootPath = [string]$appConfig.dataRoot
  }
}
# The data folder that was open last is opened again. A server that is told its data folder
# keeps to it and remembers nothing, unless it is also told where to remember.
$script:RememberDataRoot = -not $script:FixedDataRoot -and ((-not $DataRoot) -or [bool]$SettingsFile)
$usualDataRoot = ''
if (-not $DataRoot -and -not $script:FixedDataRoot) {
  $localData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  if (-not $localData) { throw 'LocalApplicationData folder is unavailable. Pass -DataRoot explicitly.' }
  $usualDataRoot = Join-Path $localData 'FlowDeskLocal\data'
}
$startDataRoot = if ($script:FixedDataRoot) { @{ path=$script:FixedDataRootPath; remembered=$false } } else { Resolve-StartDataRoot $DataRoot $usualDataRoot }
# Where this PC keeps what it has read of the operation files (see the parameter above).
$cacheRoot = ''
if ($CacheFolder) { $cacheRoot = [IO.Path]::GetFullPath($CacheFolder) }
elseif (-not $DataRoot -and -not $NoListen) {
  $localData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  if ($localData) { $cacheRoot = Join-Path $localData 'FlowDeskLocal\cache' }
}
# The files of the data folder start coming in now, aside, while the rest of the start goes on
# (lib/local.ps1, Start-StoreReadAhead): what this PC keeps of them, and from the data folder
# the ones it does not keep.
if (-not $NoListen -and $startDataRoot.path) {
  $aheadCache = ''
  if ($cacheRoot) { try { $aheadCache = Get-CacheFolder $cacheRoot ([string]$startDataRoot.path) } catch { $aheadCache = '' } }
  Start-StoreReadAhead ([string]$startDataRoot.path) 8 $aheadCache (Join-Path $script:AppRoot 'lib/cache.ps1')
}
$script:ApiToken = [guid]::NewGuid().ToString('N')
$script:Utf8 = New-Object System.Text.UTF8Encoding($false)
# Kept aside: the library below has a setting of the same name and starts it empty.
$sessionFileGiven = $SessionFile
. (Join-Path $script:AppRoot 'lib/store.ps1')
. (Join-Path $script:AppRoot 'lib/weekly.ps1')
$script:StoreCacheRoot = $cacheRoot
if (-not $NoListen) {
  # What was read of the folders for work files is kept for ten minutes (lib/workfolders.ps1):
  # reading them all again after every save took 21 seconds on a NAS (2026-11-21). They are gone
  # through between requests, and the list of the rows for other tools is first written then,
  # not before the app answers (lib/exchange.ps1, ExchangeAtOpen).
  $script:WorkFolderScanSeconds = 600
  $script:ExchangeAtOpen = $false
}
$script:SchemaPath = Join-Path $script:AppRoot 'schema/FlowDesk-schema-v2.json'
# Read the way the operation files are read (lib/store.ps1, ConvertFrom-StoreJson): the reader
# of PowerShell takes a quarter of a second for this file, at every start.
$script:Schema = ConvertFrom-StoreJson ([IO.File]::ReadAllText($script:SchemaPath, $script:Utf8))
# The remembered folder that could not be opened at this start (a share that is not connected,
# a drive that is gone): the screen says so, and the usual folder is open in its place.
$script:UnavailableDataRoot = $null
# Opens the folder a copy is fixed to, when it can be used; the screen asks again each time it
# starts, so a share that comes back is picked up without starting the app again.
function Connect-FixedDataRoot {
  $script:DataRootProblem = Test-FixedDataRoot $script:FixedDataRootPath
  if ($script:DataRootProblem) { return }
  try {
    $script:DataRoot = [IO.Path]::GetFullPath($script:FixedDataRootPath)
    Initialize-Store $script:DataRoot $script:Schema | Out-Null
  } catch { $script:DataRootProblem = 'unreachable' }
}
# Opens the data folder the app starts with. A server that listens does this after it has begun
# to listen and has called for the browser window (below). Until 2026-11-21 the data folder was
# opened and all its records were read before that, and on a network share the window came
# seconds after the console.
function Open-StartDataFolder {
  if ($script:FixedDataRoot) {
    Connect-FixedDataRoot
    if ($script:DataRootProblem) { Write-Host "The data folder of this copy cannot be used ($($script:DataRootProblem)): $($script:FixedDataRootPath)" }
    return
  }
  try {
    $script:DataRoot = [IO.Path]::GetFullPath([string]$startDataRoot.path)
    Initialize-Store $script:DataRoot $script:Schema | Out-Null
  } catch {
    if (-not $startDataRoot.remembered) { throw }
    Write-Host "The data folder used last could not be opened: $($startDataRoot.path)"
    $script:UnavailableDataRoot = [string]$startDataRoot.path
    $script:DataRoot = [IO.Path]::GetFullPath($usualDataRoot)
    Initialize-Store $script:DataRoot $script:Schema | Out-Null
  }
}
if ($NoListen) { Open-StartDataFolder }
$script:RecoveryMode = [bool]$Recovery
# A work folder is shown in Explorer only where a person started the app to use it.
$script:WorkFolderOpen = -not $NoListen -and -not $NoBrowser
# The requests after which the list of the rows for other tools is written again.
$script:ExchangeChangingRoutes = @('/api/records', '/api/records/batch', '/api/records/copy', '/api/records/move', '/api/records/delete', '/api/import',
  '/api/work-folders/open', '/api/work-folders/create', '/api/language-options/delete', '/api/setup', '/api/exchange/import')
# The records that list is made from (lib/exchange.ps1, Get-StructureExport). A request that
# cannot have changed it says so (RequestKeepsStructure), and the file is not written again.
$script:ExchangeEntities = @('Title', 'Version', 'Task', 'LanguageRow', 'LanguageOption', 'Member', 'WorkspaceSetting')
$script:RequestKeepsStructure = $false
if ($sessionFileGiven) { $script:SessionFile = [IO.Path]::GetFullPath($sessionFileGiven) }
if ($script:RecoveryMode) { Write-Host 'Recovery mode: members are chosen on the screen, and logging in is not required.' }

function Read-HttpRequest([System.IO.Stream]$stream) {
  $headerBytes = New-Object 'System.Collections.Generic.List[byte]'
  while ($headerBytes.Count -lt 16384) {
    $next = $stream.ReadByte()
    if ($next -lt 0) { throw 'Connection closed before request headers' }
    $headerBytes.Add([byte]$next)
    $n = $headerBytes.Count
    if ($n -ge 4 -and $headerBytes[$n-4] -eq 13 -and $headerBytes[$n-3] -eq 10 -and
        $headerBytes[$n-2] -eq 13 -and $headerBytes[$n-1] -eq 10) { break }
  }
  if ($headerBytes.Count -ge 16384) { throw 'Request headers are too large' }
  $lines = ([Text.Encoding]::ASCII.GetString($headerBytes.ToArray())).Split([string[]]@("`r`n"), [StringSplitOptions]::None)
  $requestLine = $lines[0].Split(' ')
  if ($requestLine.Count -ne 3 -or $requestLine[2] -notmatch '^HTTP/1\.[01]$') { throw 'Invalid HTTP request line' }
  $headers = @{}
  for ($i = 1; $i -lt $lines.Count; $i++) {
    if (-not $lines[$i]) { break }
    $colon = $lines[$i].IndexOf(':')
    if ($colon -lt 1) { throw 'Invalid HTTP header' }
    $headers[$lines[$i].Substring(0, $colon).Trim().ToLowerInvariant()] = $lines[$i].Substring($colon+1).Trim()
  }
  if ($headers.ContainsKey('transfer-encoding')) { throw 'Transfer-Encoding is not supported' }
  $length = 0
  if ($headers.ContainsKey('content-length')) {
    if (-not [int]::TryParse($headers['content-length'], [ref]$length) -or $length -lt 0 -or $length -gt 2097152) {
      throw 'Invalid Content-Length'
    }
  }
  $body = New-Object byte[] $length
  $offset = 0
  while ($offset -lt $length) {
    $read = $stream.Read($body, $offset, $length - $offset)
    if ($read -le 0) { throw 'Request body is incomplete' }
    $offset += $read
  }
  return [pscustomobject]@{
    Method = $requestLine[0]
    Target = $requestLine[1]
    Headers = $headers
    Body = $script:Utf8.GetString($body)
  }
}

function Write-HttpResponse($stream, [int]$status, [string]$contentType, [string]$body) {
  $reason = @{ 200='OK'; 201='Created'; 400='Bad Request'; 401='Unauthorized'; 403='Forbidden';
    404='Not Found'; 405='Method Not Allowed'; 409='Conflict'; 413='Payload Too Large'; 500='Internal Server Error' }[$status]
  if (-not $reason) { $reason = 'Error' }
  $payload = $script:Utf8.GetBytes($body)
  $head = "HTTP/1.1 $status $reason`r`nContent-Type: $contentType`r`nContent-Length: $($payload.Length)`r`n" +
    "Connection: close`r`nCache-Control: no-store`r`nX-Content-Type-Options: nosniff`r`n" +
    "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'`r`n`r`n"
  $headBytes = [Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($headBytes, 0, $headBytes.Length)
  $stream.Write($payload, 0, $payload.Length)
  $stream.Flush()
}

function ConvertTo-JsonBody($value) { return ConvertTo-Json -InputObject $value -Depth 100 -Compress }

function ConvertTo-ErrorResponse($failure) {
  $message = [string]$failure.Exception.Message
  $status = 500
  if ($message.StartsWith('BAD_REQUEST:')) { $status = 400; $message = $message.Substring(12) }
  elseif ($message.StartsWith('CONFLICT:')) { $status = 409; $message = $message.Substring(9) }
  elseif ($message.StartsWith('FORBIDDEN:')) { $status = 403; $message = $message.Substring(10) }
  $body = ConvertTo-JsonBody @{ error=$message }
  # A save that changed the same field as a newer version carries both values, already as JSON,
  # so that the screen can offer the choice.
  $detail = $null
  if ($null -ne $failure.Exception.Data) { $detail = $failure.Exception.Data['conflict'] }
  if ($status -eq 409 -and $detail -is [string] -and $detail) {
    $body = '{"error":' + (ConvertTo-Json -InputObject $message -Compress) + ',"conflict":' + $detail + '}'
  }
  return @{ Status=$status; Message=$message; Body=$body }
}

function Get-QueryMap([string]$target) {
  $map = @{}
  $question = $target.IndexOf('?')
  $pairs = if ($question -lt 0) { @() } else { $target.Substring($question + 1).Split('&') }
  foreach ($pair in $pairs) {
    if (-not $pair) { continue }
    $parts = $pair.Split('=', 2)
    $key = [uri]::UnescapeDataString($parts[0].Replace('+',' '))
    $value = if ($parts.Count -gt 1) { [uri]::UnescapeDataString($parts[1].Replace('+',' ')) } else { '' }
    $map[$key] = $value
  }
  # With the members fixed to Windows users, the member is the one of this PC (see Invoke-Route).
  if ($script:RequestMemberId) { $map['memberId'] = $script:RequestMemberId }
  return $map
}

function Invoke-Route($request) {
  $method = $request.Method
  $path = $request.Target.Split('?')[0]
  $hostName = [string]$request.Headers['host']
  if ($hostName -ne "127.0.0.1:$Port" -and $hostName -ne "localhost:$Port") {
    return @{ Status=403; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Invalid Host header' }) }
  }
  if ($method -ne 'GET' -and $method -ne 'POST') {
    return @{ Status=405; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Method not allowed' }) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/health') {
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ ok=$true; storageFormat='json'; port=$Port }) }
  }
  # Schema v2 constraints workspace-identity and member-login: who the request comes from.
  $script:RequestMemberId = $null
  $script:RequestSession = $null
  $sessionToken = [string]$request.Headers['x-flowdesk-session']
  # A copy fixed to a data folder that cannot be used answers nothing but the start-up question,
  # and that with the reason; each time the screen starts, the folder is tried again.
  if ($script:FixedDataRoot -and $script:DataRootProblem -and $method -eq 'GET' -and $path -eq '/api/bootstrap') { Connect-FixedDataRoot }
  if ($script:FixedDataRoot -and $script:DataRootProblem) {
    if ($method -eq 'GET' -and $path -eq '/api/bootstrap') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ token=$script:ApiToken;
        fixedWorkspace=$true; workspacePath=$script:FixedDataRootPath; workspaceProblem=$script:DataRootProblem }) }
    }
    if ($path.StartsWith('/api/')) {
      return @{ Status=503; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='The data folder is not connected' }) }
    }
  }
  if ($method -eq 'GET' -and $path -eq '/api/bootstrap') {
    $info = Get-SessionInfo $sessionToken
    $info.token = $script:ApiToken
    $info.workspacePath = $script:DataRoot
    # The data folders this PC used before, and the remembered one that could not be opened.
    $info.recentWorkspaces = @(Get-RecentDataRoots)
    $info.unavailableWorkspace = $script:UnavailableDataRoot
    $info.fixedWorkspace = [bool]$script:FixedDataRoot
    # Data without a member yet asks for its first administrator. A copy that was handed out does
    # not: whoever opened it first would become one. The one who hands it out makes the first.
    if ($script:FixedDataRoot -and $info.setup) { $info.setup = $false; $info.workspaceProblem = 'empty' }
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $info) }
  }
  # Where logging in is required, the member of every request is the one who logged in, whatever
  # the request says. Without a login only the start-up information, logging in and the data
  # folder are answered; a member who still has their initial password may only change it.
  if ($path.StartsWith('/api/') -and
      $path -notin @('/api/health', '/api/workspace', '/api/schema', '/api/session/login', '/api/session/windows') -and
      (Get-CachedIdentityMode) -eq 'login') {
    $session = Resolve-LoginSession (Get-StoreState) $sessionToken
    if (-not $session) {
      return @{ Status=401; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Login required' }) }
    }
    if ($session.mustChangePassword -and $path -notin @('/api/account/password', '/api/session/logout')) {
      return @{ Status=403; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Change your password first' }) }
    }
    $script:RequestMemberId = $session.memberId
    $script:RequestSession = $session
  }
  # The folders of language rows that hold the Excel files their BUG counts come from, and one such file.
  if ($method -eq 'GET' -and $path -eq '/api/work-folders') {
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Get-WorkFolder (Get-QueryMap $request.Target))) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/import/targets') {
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Get-ImportTargets)) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/account/states') {
    $states = Get-AccountStates (Get-QueryMap $request.Target)
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $states) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/workspace') {
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Get-WorkspaceInfo)) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/schema') {
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=[IO.File]::ReadAllText($script:SchemaPath, $script:Utf8) }
  }
  if ($method -eq 'GET' -and $path -eq '/openapi.json') {
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=[IO.File]::ReadAllText((Join-Path $script:AppRoot 'openapi.json'), $script:Utf8) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/records') {
    $query = Get-QueryMap $request.Target
    $records = @(Search-Records $query)
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ records=$records; count=$records.Count }) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/titles') {
    $query = Get-QueryMap $request.Target
    $query['entity'] = 'Title'
    $records = @(Search-Records $query)
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ records=$records; count=$records.Count }) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/activity') {
    $activity = Get-RecentActivity (Get-QueryMap $request.Target)
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $activity) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/report-snapshots') {
    $snapshots = Get-ReportSnapshots (Get-QueryMap $request.Target)
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $snapshots) }
  }
  if ($method -eq 'GET' -and $path -eq '/api/weekly-ledger') {
    $ledger = Get-WeeklyLedger (Get-QueryMap $request.Target)
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $ledger) }
  }
  if ($method -eq 'GET' -and $path -in @('/api/weekly-draft', '/api/weekly-submissions')) {
    $query = Get-QueryMap $request.Target
    $report = if ($path -eq '/api/weekly-draft') { Get-WeeklyDraft $query } else { Get-WeeklySubmission $query }
    if ($null -eq $report) {
      return @{ Status=404; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Weekly report is not available' }) }
    }
    return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $report) }
  }
  if ($method -eq 'POST' -and $path -like '/api/*') {
    $origin = [string]$request.Headers['origin']
    if ($origin -and $origin -ne "http://127.0.0.1:$Port" -and $origin -ne "http://localhost:$Port") {
      return @{ Status=403; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Invalid Origin header' }) }
    }
    if ([string]$request.Headers['x-flowdesk-token'] -ne $script:ApiToken) {
      return @{ Status=403; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Missing API token' }) }
    }
    if ([string]$request.Headers['content-type'] -notmatch '^application/json(?:\s*;|$)') {
      return @{ Status=400; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='JSON body required' }) }
    }
    try { $payload = ConvertFrom-Json -InputObject $request.Body } catch {
      return @{ Status=400; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='Invalid JSON body' }) }
    }
    if ($script:RequestMemberId -and $payload -is [pscustomobject]) {
      $payload | Add-Member -NotePropertyName memberId -NotePropertyValue $script:RequestMemberId -Force
    }
    # Logging in and out, and passwords (constraint member-login).
    if ($path -eq '/api/session/login') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Invoke-PasswordLogin $payload)) }
    }
    # Importing rows from a file (constraint data-import): a trial run that saves nothing, or the import itself.
    if ($path -eq '/api/import') {
      $imported = Invoke-DataImport $payload
      # A trial run saves nothing, so the list of the rows for other tools stays as it is.
      if (-not $imported.applied) { $script:RequestKeepsStructure = $true }
      # The rows an import made get their folders, like rows made on the screen.
      $rowsMade = 0
      if ($imported.applied) { foreach ($count in @($imported.result.counts.Values)) { $rowsMade += [int]$count.created } }
      if ($rowsMade -gt 0) { try { Add-MissingWorkFolders | Out-Null } catch { } }
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $imported) }
    }
    # What other tools put into the folders for handing files over is read and saved (constraint data-exchange).
    if ($path -eq '/api/exchange/import') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Invoke-ExchangeImport $payload)) }
    }
    if ($script:FixedDataRoot -and $path -in @('/api/setup', '/api/workspace')) {
      $refusal = if ($path -eq '/api/setup') { 'The first administrator is not made from a copy that was handed out' }
        else { 'The data folder of this copy is fixed by its settings file' }
      return @{ Status=400; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error=$refusal }) }
    }
    if ($path -eq '/api/setup') {
      return @{ Status=201; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Invoke-FirstSetup $payload)) }
    }
    if ($path -eq '/api/session/windows') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Invoke-WindowsLogin)) }
    }
    if ($path -eq '/api/session/logout') {
      Remove-LoginSession $sessionToken
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ ok=$true }) }
    }
    if ($path -eq '/api/session/elevate') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Invoke-Elevate $payload $script:RequestSession)) }
    }
    if ($path -eq '/api/account/password') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Set-OwnPassword $payload)) }
    }
    if ($path -eq '/api/account/reset') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Reset-MemberPassword $payload)) }
    }
    if ($path -eq '/api/account/unlock') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Unlock-Member $payload)) }
    }
    # Several kinds of records read in one request. It changes nothing, so a member who only views may ask too.
    if ($path -eq '/api/records/read') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Search-RecordSets $payload)) }
    }
    # A member whose role is "view only" changes nothing (constraint member-role). Saving a record
    # checks this itself; the other operations that change data are checked here.
    if ($path -in @('/api/records/copy', '/api/records/move', '/api/records/delete', '/api/titles/colors',
        '/api/language-options/delete', '/api/weekly-submissions', '/api/weekly-indirect-submissions') -and
        (Test-MemberViewer (Get-StoreState) ([string]$payload.memberId))) {
      return @{ Status=403; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='This account can only view' }) }
    }
    if ($path -eq '/api/workspace') {
      if (-not $payload.path -or [string]::IsNullOrWhiteSpace([string]$payload.path)) {
        return @{ Status=400; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='path is required' }) }
      }
      $newRoot = [IO.Path]::GetFullPath([string]$payload.path)
      Initialize-Store $newRoot $script:Schema | Out-Null
      # This folder is the one to open at the next start, and it is offered again later.
      Save-LocalDataRoot $newRoot ([string]$script:DataRoot)
      $script:DataRoot = $newRoot
      $script:UnavailableDataRoot = $null
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Get-WorkspaceInfo)) }
    }
    # The folders for work files (constraint work-folders): shown in Explorer, or made for a row and the rows below it.
    if ($path -eq '/api/work-folders/open') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (Open-WorkFolder $payload)) }
    }
    if ($path -eq '/api/work-folders/create') {
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody (New-WorkFolders $payload)) }
    }
    if ($path -eq '/api/records') {
      # The place for the folders of the titles (constraint work-folder-root): when it is changed,
      # the folders go from the old place to the new one, and the answer names those that stayed.
      $rootBefore = if ([string]$payload.entity -eq 'WorkspaceSetting') { Get-WorkFolderRoot (Get-StoreState) } else { $null }
      # The list of the rows for other tools says nothing of what the other records hold
      # (daily work, reports, what a member chose for their screen): saving those leaves it as it is.
      if ([string]$payload.entity -cnotin $script:ExchangeEntities) { $script:RequestKeepsStructure = $true }
      $saved = Save-Record $payload
      if ($rootBefore) {
        $rootAfter = Get-WorkFolderRoot (Get-StoreState)
        if (-not (Test-SameFolder $rootBefore $rootAfter) -and $saved -is [System.Collections.IDictionary]) {
          $movedFolders = Move-WorkFoldersToRoot $rootBefore $rootAfter
          $saved['workFolders'] = @{ root=$rootAfter; moved=$movedFolders.moved; left=@($movedFolders.left) }
        }
      }
      # A new row gets its folder and a row that was renamed takes its folder along; this never fails the save.
      Sync-WorkFoldersAfterSave $payload $saved
      $status = if ($payload.baseEventId) { 200 } else { 201 }
      return @{ Status=$status; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $saved) }
    }
    # Several records changed in one go, for the rows a person chose (constraint bulk-change).
    if ($path -eq '/api/records/batch') {
      $set = Save-RecordSet $payload
      # A row whose name changed takes its folder along, as after a single save.
      $structure = $false
      $sent = @($payload.saves)
      for ($at = 0; $at -lt @($set.results).Count; $at++) {
        $result = @($set.results)[$at]
        if (-not $result.ok) { continue }
        if ([string]$result.entity -cin $script:ExchangeEntities) { $structure = $true }
        Sync-WorkFoldersAfterSave $sent[$at] $result
      }
      if (-not $structure) { $script:RequestKeepsStructure = $true }
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $set) }
    }
    if ($path -eq '/api/records/copy') {
      $copied = Copy-HierarchyRecord $payload
      # The copy and the rows copied with it get their folders (empty: files are not copied).
      Add-WorkFoldersForRow ([string]$payload.entity) ([string]$copied.record.id)
      return @{ Status=201; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $copied) }
    }
    if ($path -eq '/api/records/move') {
      # A row that goes under another row takes its folder along. A folder that cannot be moved
      # (a file in it is open) stays where it was, and the answer says where.
      $folderBefore = Get-WorkFolderPath ([string]$payload.entity) ([string]$payload.id)
      $moved = Move-HierarchyRecord $payload
      $folderLeft = Move-WorkFolderAfterMove $folderBefore ([string]$payload.entity) ([string]$payload.id)
      if ($folderLeft -and $moved -is [System.Collections.IDictionary]) { $moved['workFolderLeft'] = $folderLeft }
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $moved) }
    }
    if ($path -eq '/api/activity/seen') {
      $seen = Set-ActivitySeen $payload
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $seen) }
    }
    if ($path -eq '/api/titles/colors') {
      $coloured = Set-MissingTitleColors $payload
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $coloured) }
    }
    if ($path -eq '/api/records/delete') {
      $deleted = Remove-HierarchyRecord $payload
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $deleted) }
    }
    if ($path -eq '/api/language-options/delete') {
      $deleted = Remove-LanguageOption $payload
      return @{ Status=200; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $deleted) }
    }
    if ($path -eq '/api/weekly-submissions') {
      $saved = Submit-WeeklyReport $payload
      return @{ Status=201; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $saved) }
    }
    if ($path -eq '/api/weekly-indirect-submissions') {
      $saved = Submit-WeeklyIndirect $payload
      return @{ Status=201; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody $saved) }
    }
  }
  $static = @{ '/'='index.html'; '/app.js'='app.js'; '/i18n.js'='i18n.js'; '/layout.js'='layout.js'; '/weekly.js'='weekly.js';
    '/reports.js'='reports.js'; '/reports-data.js'='reports-data.js'; '/daily.js'='daily.js'; '/overview.js'='overview.js'; '/styles.css'='styles.css'; '/layout.css'='layout.css';
    '/overview.css'='overview.css'; '/overview-data.js'='overview-data.js'; '/overview-views.js'='overview-views.js'; '/overview-hours.js'='overview-hours.js'; '/overview-members.js'='overview-members.js'; '/overview-gantt.js'='overview-gantt.js';
    '/hierarchy-create.js'='hierarchy-create.js'; '/finance.js'='finance.js'; '/mytasks.js'='mytasks.js'; '/archive.js'='archive.js'; '/activity.js'='activity.js';
    '/permissions.js'='permissions.js'; '/theme.js'='theme.js'; '/preferences.js'='preferences.js'; '/view-settings.js'='view-settings.js';
    '/account.js'='account.js'; '/members.js'='members.js'; '/import.js'='import.js'; '/import-data.js'='import-data.js';
    '/xlsx-read.js'='xlsx-read.js'; '/xlsx-write.js'='xlsx-write.js'; '/work-folders.js'='work-folders.js';
    '/daily-mail-data.js'='daily-mail-data.js'; '/daily-mail.js'='daily-mail.js' }
  if ($path -cmatch '^/locales/[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*\.json$') { $static[$path] = $path.TrimStart('/') }
  if ($method -eq 'GET' -and $static.ContainsKey($path)) {
    $file = Join-Path (Join-Path $script:AppRoot 'www') $static[$path]
    if (-not [IO.File]::Exists($file)) { return @{ Status=404; Type='text/plain; charset=utf-8'; Body='File not found' } }
    $type = if ($path -eq '/') { 'text/html; charset=utf-8' }
      elseif ($path.EndsWith('.js')) { 'text/javascript; charset=utf-8' }
      elseif ($path.EndsWith('.json')) { 'application/json; charset=utf-8' }
      else { 'text/css; charset=utf-8' }
    return @{ Status=200; Type=$type; Body=[IO.File]::ReadAllText($file, $script:Utf8) }
  }
  if ($path -like '/api/*') {
    return @{ Status=404; Type='application/json; charset=utf-8'; Body=(ConvertTo-JsonBody @{ error='API route not found' }) }
  }
  return @{ Status=404; Type='text/plain; charset=utf-8'; Body='Not found' }
}

if ($NoListen) { return }
$listener = New-Object System.Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $Port)
try {
  $listener.Start()
  $url = "http://127.0.0.1:$Port/"
  Write-Host "FlowDesk local web: $url"
  Write-Host 'Close this console window to stop the server.'
  if (-not $NoBrowser) { Start-Process $url | Out-Null }
  # The browser window is on its way; the data folder is opened while it comes up. Its records
  # are put together when the first request needs them, from the files that have been coming in
  # aside since the start: the page itself is handed out before that, so the window has
  # something to show while the data is read.
  $opening = [Diagnostics.Stopwatch]::StartNew()
  Open-StartDataFolder
  Write-Host ("Data folder: {0} (opened in {1:n1} s)" -f $script:DataRoot, $opening.Elapsed.TotalSeconds)
  # While the server answers requests, those that only read list the operation files once a
  # second at most (what another PC saved is seen that much later; what this PC saves, at once).
  $script:StoreStateListEvery = 1000
  # What can wait is done while nobody asks for anything: once this long has passed without a
  # request. The folders for work files are gone through a few at a time, giving way to the next
  # request (lib/workfolders.ps1, Step-WorkFolderRound); and the list of the rows for other
  # tools is written. Writing it holds up whoever asks at that moment, so it does not follow
  # each save at once. When the requests do not stop, it is written after a minute.
  $quietMilliseconds = 1500
  # The operation files are listed once for each request (lib/store.ps1, StoreStateRequest).
  $script:StoreStateRequest = $true
  # What can do without the earlier versions of the records does not wait for them.
  $script:StoreHistoryAside = $true
  $pending = $null
  # Whether anything was asked for since the folders were last gone through: an app that is
  # left open and not used does not go on reading the data folder.
  $used = $true
  while ($true) {
    if ($null -eq $pending) { $pending = $listener.AcceptTcpClientAsync() }
    while (-not $pending.Wait($quietMilliseconds)) {
      $script:StoreStateListed = $false
      # The earlier versions of the records are read aside, and the picture the next start begins
      # with is made aside (lib/store.ps1, Step-StoreAside). Both only begin here, so they come
      # before what takes time.
      try { Step-StoreAside } catch { }
      if ($script:StoreHistoryNote) {
        Write-Host ("Earlier versions: {0} files, {1} of them read from the data folder ({2:n1} s, aside)" -f
          $script:StoreHistoryNote.files, $script:StoreHistoryNote.fromFolder, $script:StoreHistoryNote.seconds)
        $script:StoreHistoryNote = $null
      }
      $round = $false
      if ($used -and (Test-WorkFolderRoundDue)) {
        $round = $true
        try { while (-not $pending.IsCompleted -and $round) { $round = Step-WorkFolderRound 250 } } catch { $round = $false }
        if (-not $round) { $used = $false }
      }
      # The list waits for the round: it names the folder of every row.
      if (-not $round -and -not $pending.IsCompleted) { Update-StructureExport }
      # What was read from the data folder is kept on this PC (lib/cache.ps1), a part at a time.
      $more = $true
      try { while ($more -and -not $pending.IsCompleted) { $more = Save-StoreCache } } catch { }
    }
    $client = $pending.Result
    $pending = $null
    $used = $true
    $script:StoreStateListed = $false
    $client.ReceiveTimeout = 10000
    $client.SendTimeout = 10000
    $stream = $client.GetStream()
    $method = '?'; $target = '?'; $status = 500
    $silent = $false
    $took = [Diagnostics.Stopwatch]::StartNew()
    try {
      $request = Read-HttpRequest $stream
      $method = $request.Method; $target = $request.Target
      # A request that only reads takes the state of a moment ago instead of listing the
      # operation files again (lib/store.ps1, StoreStateQuick): a page asks for many things at once.
      $script:StoreStateQuick = ($method -eq 'GET' -or ($method -eq 'POST' -and ([string]$target).Split('?')[0] -eq '/api/records/read'))
      $script:RequestKeepsStructure = $false
      try { $response = Invoke-Route $request } finally { $script:StoreStateQuick = $false }
      $status = [int]$response.Status
      Write-HttpResponse $stream $status $response.Type $response.Body
      # The list of the rows for other tools (constraint data-exchange) is written again after
      # what changes it: not now, but once the requests have stopped for a moment (above).
      if ($method -eq 'POST' -and $status -lt 400 -and -not $script:RequestKeepsStructure -and
          ([string]$target).Split('?')[0] -in $script:ExchangeChangingRoutes) { Set-StructureExportDue }
      if ((Get-StructureExportWait) -gt 60) { Update-StructureExport }
    } catch {
      $failure = $_
      $status = 500
      # A browser keeps a connection or two ready that it then closes without asking for
      # anything. That is no error, and nothing is written about it (until 2026-11-21 each one
      # left two lines that began with ERROR in this window).
      if ($method -eq '?' -and [string]$failure.Exception.Message -like '*Connection closed before request headers*') { $silent = $true }
      else {
        # Whatever goes wrong while the error reply is built or sent, the server keeps running.
        try {
          $failed = ConvertTo-ErrorResponse $failure
          $status = [int]$failed.Status
          Write-Host "ERROR: $($failed.Message)"
          Write-HttpResponse $stream $status 'application/json; charset=utf-8' $failed.Body
        } catch { Write-Host "ERROR: $($failure.Exception.Message)" }
      }
    } finally {
      # How the records came in, when this request was the one that read them all.
      if ($script:StoreReadNote) {
        # since: how many files came after the picture the state began with (lib/store.ps1).
        $said = 'Records: {0} files, {1} of them read from the data folder, the rest kept on this PC ({2:n1} s)'
        if ($null -ne $script:StoreReadNote.since) {
          $said = 'Records: {0} files, {1} of them read from the data folder; begun with what this PC kept of the records, {3} files came since ({2:n1} s)'
        }
        Write-Host ($said -f $script:StoreReadNote.files, $script:StoreReadNote.fromFolder, $script:StoreReadNote.seconds, $script:StoreReadNote.since)
        $script:StoreReadNote = $null
      }
      # The earlier versions of the records are read aside once nobody asks for anything (above).
      # Where the requests do not stop, that begins now: the page has long been shown.
      if ($opening.Elapsed.TotalSeconds -gt 5) { try { Start-StoreHistory } catch { } }
      # The last number is how long the request took, in milliseconds.
      if (-not $silent) { Write-Host ("{0} {1} {2} {3} {4}ms" -f (Get-Date -Format 'HH:mm:ss'), $method, $target, $status, $took.ElapsedMilliseconds) }
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
