# Accounts (Schema v2 constraints workspace-identity, member-login, member-role, member-admin):
# who is using the screen, how they log in, what their role lets them do, and who manages the
# members. With identityMode=login the server answers every request as the member who logged in,
# never as the member the request names. This keeps a member from acting as someone else inside
# the app; it does not guard the files of the data folder.

# The tests put values here to stand for another PC and to keep the logins out of the real folder.
$script:WindowsUserOverride = $null
$script:SessionFile = $null
# Set by server.ps1 -Recovery: members are chosen on the screen, whatever the workspace says.
$script:RecoveryMode = $false
# The login the request being answered came with (set by the server for each request, and
# nothing when the store is called directly).
$script:RequestSession = $null
# Logins by Windows user whose administrator entered their password: token hash -> until (UTC).
$script:Elevated = @{}
$script:ModeCache = $null
$script:CredentialWrite = $false
$script:MemberRoles = @('member', 'admin', 'viewer')
$script:PasswordIterations = 100000
$script:LockAfterFailures = 5
$script:LockMinutes = 30
$script:ElevateMinutes = 15

function Get-CurrentWindowsUser {
  if ($script:WindowsUserOverride) { return [string]$script:WindowsUserOverride }
  return [string][Environment]::UserName
}

function Test-AnyAdmin($state) {
  if (-not $state.records.Member) { return $false }
  foreach ($entry in $state.records.Member.Values) { if ($entry.record.isAdmin -eq $true) { return $true } }
  return $false
}

# The role of a member. A record saved before roles existed is an administrator or a member.
function Get-MemberRole($record) {
  if ($record.role -cin $script:MemberRoles) { return [string]$record.role }
  if ($record.isAdmin -eq $true) { return 'admin' }
  return 'member'
}

function Test-MemberViewer($state, [string]$memberId) {
  return [bool]($memberId -and $state.records.Member -and $state.records.Member[$memberId] -and
    (Get-MemberRole $state.records.Member[$memberId].record) -eq 'viewer')
}

# A value that is a moment in time, as the text it is saved as (the reader may hand back a date).
function ConvertTo-InstantText($value) {
  if ($value -is [datetime]) { return $value.ToUniversalTime().ToString('o') }
  return [string]$value
}

# The settings record of the workspace, or nothing. If two were ever made at the same moment on
# two PCs, the older one is the one that counts.
function Get-WorkspaceSetting($state) {
  $found = $null
  if (-not $state.records.WorkspaceSetting) { return $found }
  foreach ($entry in $state.records.WorkspaceSetting.Values) {
    if (-not $found -or (ConvertTo-InstantText $entry.record.createdAt) -lt (ConvertTo-InstantText $found.record.createdAt)) { $found = $entry }
  }
  return $found
}

# choose: members are chosen on the screen. login: logging in is required. (For one day the
# second way was called windows; a record that still says so means login.)
function Get-IdentityMode($state) {
  if ($script:RecoveryMode) { return 'choose' }
  $setting = Get-WorkspaceSetting $state
  if ($setting -and $setting.record.identityMode -cin @('login', 'windows')) { return 'login' }
  return 'choose'
}

# The same answer without reading every record again: the setting lives in the shared folder,
# so it is kept until a file there is added.
function Get-CachedIdentityMode {
  # Kept for the state it was worked out from. (Until 2026-11-21 the shared operation files
  # were listed here for every request, to see whether anything had changed: one more trip to
  # the data folder each time. Reading the state already tells that.)
  $state = Get-StoreState
  if ($script:ModeCache -and [object]::ReferenceEquals($script:ModeCache.state, $state) -and $script:ModeCache.recovery -eq [bool]$script:RecoveryMode) {
    return $script:ModeCache.mode
  }
  $mode = Get-IdentityMode $state
  $script:ModeCache = @{ state=$state; recovery=[bool]$script:RecoveryMode; mode=$mode }
  return $mode
}

# The member registered under the Windows user this server runs as: the name without a domain,
# compared without regard to case. A member whose use was stopped is not found.
function Get-WindowsMember($state) {
  $name = (Get-CurrentWindowsUser).Trim()
  if (-not $name -or -not $state.records.Member) { return $null }
  foreach ($entry in $state.records.Member.Values) {
    if ($entry.record.active -eq $false) { continue }
    if ([string]::Equals(([string]$entry.record.windowsUserName).Trim(), $name, [StringComparison]::OrdinalIgnoreCase)) { return $entry }
  }
  return $null
}

function Get-LoginMember($state, [string]$loginName) {
  $name = $loginName.Trim()
  if (-not $name -or -not $state.records.Member) { return $null }
  foreach ($entry in $state.records.Member.Values) {
    if ($entry.record.active -eq $false) { continue }
    if ([string]::Equals(([string]$entry.record.loginName).Trim(), $name, [StringComparison]::OrdinalIgnoreCase)) { return $entry }
  }
  return $null
}

# ---- passwords ---------------------------------------------------------------------------------

# The password record of a member, or nothing. A member has one; the older counts if two were made.
function Get-MemberCredentialEntry($state, [string]$memberId) {
  $found = $null
  if (-not $memberId -or -not $state.records.MemberCredential) { return $found }
  foreach ($entry in $state.records.MemberCredential.Values) {
    if ([string]$entry.record.memberId -ne $memberId) { continue }
    if (-not $found -or (ConvertTo-InstantText $entry.record.createdAt) -lt (ConvertTo-InstantText $found.record.createdAt)) { $found = $entry }
  }
  return $found
}

function Get-PasswordHash([string]$password, [string]$salt, [int]$iterations) {
  $derive = New-Object System.Security.Cryptography.Rfc2898DeriveBytes($password, [Convert]::FromBase64String($salt), $iterations,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256)
  try { return [Convert]::ToBase64String($derive.GetBytes(32)) } finally { $derive.Dispose() }
}

# Compares in the same time whatever the place of the first difference.
function Test-MemberPassword($entry, [string]$password) {
  if (-not $entry -or -not $entry.record.passwordHash -or -not $password) { return $false }
  $expected = [string]$entry.record.passwordHash
  $given = Get-PasswordHash $password ([string]$entry.record.passwordSalt) ([int]$entry.record.iterations)
  if ($expected.Length -ne $given.Length) { return $false }
  $difference = 0
  for ($index = 0; $index -lt $expected.Length; $index++) { $difference = $difference -bor ([int]$expected[$index] -bxor [int]$given[$index]) }
  return ($difference -eq 0)
}

function Assert-NewPassword([string]$password) {
  if ($password.Length -lt 8 -or $password.Length -gt 128) { throw 'BAD_REQUEST:The password is 8 to 128 characters' }
}

# The password record is written here and nowhere else (the general save refuses it).
function Write-MemberCredential($state, [string]$memberId, [string]$actorId, $data) {
  $entry = Get-MemberCredentialEntry $state $memberId
  $script:CredentialWrite = $true
  try {
    if ($entry) {
      return Save-Record @{ entity='MemberCredential'; memberId=$actorId; baseEventId=$entry.headEventId; data=(@{ id=$entry.record.id } + $data) }
    }
    return Save-Record @{ entity='MemberCredential'; memberId=$actorId; data=(@{ memberId=$memberId } + $data) }
  } finally { $script:CredentialWrite = $false }
}

# A new password: a new salt, no failures, no lock, and a new moment that ends every earlier login.
function Set-MemberPassword($state, [string]$memberId, [string]$actorId, [string]$password, [bool]$mustChange) {
  $bytes = New-Object byte[] 16
  $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $random.GetBytes($bytes) } finally { $random.Dispose() }
  $salt = [Convert]::ToBase64String($bytes)
  return Write-MemberCredential $state $memberId $actorId @{ passwordSalt=$salt;
    passwordHash=(Get-PasswordHash $password $salt $script:PasswordIterations); iterations=$script:PasswordIterations;
    mustChangePassword=$mustChange; failedAttempts=0; lockedUntil=$null; passwordChangedAt=[DateTime]::UtcNow.ToString('o') }
}

function Get-CredentialLockEnd($entry) {
  if (-not $entry -or -not $entry.record.lockedUntil) { return $null }
  $until = ConvertTo-ActivityInstant (ConvertTo-InstantText $entry.record.lockedUntil)
  if ($null -ne $until -and $until -gt [DateTime]::UtcNow) { return $until }
  return $null
}

# A wrong password counts against the member; the fifth in a row locks the account.
function Add-LoginFailure($state, $entry, [string]$memberId) {
  $count = [int]$entry.record.failedAttempts + 1
  if ($count -ge $script:LockAfterFailures) {
    Write-MemberCredential $state $memberId $memberId @{ failedAttempts=0;
      lockedUntil=[DateTime]::UtcNow.AddMinutes($script:LockMinutes).ToString('o') } | Out-Null
  } else {
    Write-MemberCredential $state $memberId $memberId @{ failedAttempts=$count } | Out-Null
  }
}

function Clear-LoginFailures($state, $entry, [string]$memberId) {
  if ([int]$entry.record.failedAttempts -gt 0 -or $entry.record.lockedUntil) {
    Write-MemberCredential $state $memberId $memberId @{ failedAttempts=0; lockedUntil=$null } | Out-Null
  }
}

# ---- logins kept on this PC --------------------------------------------------------------------
# A login is a random token the browser keeps. This PC keeps its hash, with the member and the
# workspace, in a file of its own outside the data folder, so a login lasts until "log out".

function Get-SessionFilePath {
  if ($script:SessionFile) { return [string]$script:SessionFile }
  return (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'FlowDeskLocal\sessions.json')
}

# Hands the logins back one by one (callers collect them with @(...)): a list handed back as one
# value would be wrapped a second time by the caller.
function Read-LoginSessions {
  $path = Get-SessionFilePath
  if (-not [IO.File]::Exists($path)) { return }
  try { $list = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path)) } catch { return }
  foreach ($item in @($list)) { if ($item -and $item.tokenHash) { $item } }
}

function Write-LoginSessions($list) {
  $path = Get-SessionFilePath
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
  [IO.File]::WriteAllText($path, (ConvertTo-Json -InputObject @($list) -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
}

function Get-TokenHash([string]$token) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token)))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

# stamp: for a login by password, the moment the password was set; a later password ends the login.
function New-LoginSession([string]$memberId, [string]$method, [string]$stamp) {
  $bytes = New-Object byte[] 32
  $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $random.GetBytes($bytes) } finally { $random.Dispose() }
  $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  $sessions = @(Read-LoginSessions) + ,([pscustomobject]@{ tokenHash=(Get-TokenHash $token); workspaceId=[string](Get-WorkspaceInfo).workspaceId;
    memberId=$memberId; method=$method; stamp=$stamp; createdAt=[DateTime]::UtcNow.ToString('o') })
  Write-LoginSessions $sessions
  return $token
}

function Remove-LoginSession([string]$token) {
  if (-not $token) { return }
  $hash = Get-TokenHash $token
  $script:Elevated.Remove($hash)
  Write-LoginSessions @(@(Read-LoginSessions) | Where-Object { $_.tokenHash -ne $hash })
}

# The login a token stands for, or nothing: the member must still be in use, and for a login by
# password the password must be the one it was made with; for a login by Windows user, the
# Windows user of this PC must still be the member's.
function Resolve-LoginSession($state, [string]$token) {
  if (-not $token) { return $null }
  $hash = Get-TokenHash $token
  $workspaceId = [string](Get-WorkspaceInfo).workspaceId
  $found = @(@(Read-LoginSessions) | Where-Object { $_.tokenHash -eq $hash -and $_.workspaceId -eq $workspaceId })[0]
  if (-not $found) { return $null }
  $memberId = [string]$found.memberId
  $member = if ($state.records.Member) { $state.records.Member[$memberId] } else { $null }
  $valid = [bool]($member -and $member.record.active -ne $false)
  $mustChange = $false
  if ($valid -and $found.method -eq 'windows') {
    $mine = Get-WindowsMember $state
    $valid = [bool]($mine -and [string]$mine.record.id -eq $memberId)
  } elseif ($valid) {
    $credential = Get-MemberCredentialEntry $state $memberId
    $valid = [bool]($credential -and (ConvertTo-InstantText $credential.record.passwordChangedAt) -eq [string]$found.stamp)
    if ($valid) { $mustChange = ($credential.record.mustChangePassword -eq $true) }
  }
  if (-not $valid) { Remove-LoginSession $token; return $null }
  $until = $script:Elevated[$hash]
  return @{ token=$token; tokenHash=$hash; memberId=$memberId; method=[string]$found.method; mustChangePassword=$mustChange;
    elevated=[bool]($found.method -ne 'windows' -or ($until -and $until -gt [DateTime]::UtcNow)) }
}

# What the screen needs to know at the start: how members are decided here, and who is logged in.
function Get-SessionInfo([string]$token) {
  $state = Get-StoreState
  $mode = Get-IdentityMode $state
  $session = if ($mode -eq 'login') { Resolve-LoginSession $state $token } else { $null }
  return @{ identityMode=$mode; recovery=[bool]$script:RecoveryMode; windowsUserName=(Get-CurrentWindowsUser);
    # A data folder without any member: the screen asks for its first administrator.
    setup=[bool](-not $state.records.Member -or $state.records.Member.Count -eq 0);
    memberId=$(if ($session) { $session.memberId } else { $null });
    loginMethod=$(if ($session) { $session.method } else { $null });
    mustChangePassword=[bool]($session -and $session.mustChangePassword);
    # Whether the Windows user of this PC may log in without a password.
    windowsLogin=[bool]($mode -eq 'login' -and (Get-WindowsMember $state)) }
}

function Invoke-PasswordLogin($request) {
  $request = ConvertTo-Plain $request
  $state = Get-StoreState
  $wrong = 'BAD_REQUEST:The login name or the password is wrong'
  $member = Get-LoginMember $state ([string]$request.loginName)
  $credential = if ($member) { Get-MemberCredentialEntry $state ([string]$member.record.id) } else { $null }
  # An unknown login name is refused in the same words as a wrong password.
  if (-not $member -or -not $credential) { throw $wrong }
  $memberId = [string]$member.record.id
  if (Get-CredentialLockEnd $credential) { throw 'BAD_REQUEST:This account is locked. Try again later, or ask an administrator to unlock it' }
  if (-not (Test-MemberPassword $credential ([string]$request.password))) {
    Add-LoginFailure $state $credential $memberId
    throw $wrong
  }
  Clear-LoginFailures $state $credential $memberId
  $token = New-LoginSession $memberId 'password' (ConvertTo-InstantText $credential.record.passwordChangedAt)
  return @{ token=$token; memberId=$memberId; mustChangePassword=($credential.record.mustChangePassword -eq $true) }
}

function Invoke-WindowsLogin {
  $state = Get-StoreState
  $member = Get-WindowsMember $state
  if (-not $member) { throw 'BAD_REQUEST:The Windows user of this PC is not registered as a member' }
  $memberId = [string]$member.record.id
  return @{ token=(New-LoginSession $memberId 'windows' ''); memberId=$memberId; mustChangePassword=$false }
}

# A data folder without any member starts with its first administrator: a name, a login name and
# a password, given at once. The member is made an administrator, logging in becomes required,
# and the one who did this is logged in (constraints member-login and workspace-identity).
function Invoke-FirstSetup($request) {
  $request = ConvertTo-Plain $request
  $state = Get-StoreState
  if ($state.records.Member -and $state.records.Member.Count -gt 0) { throw 'CONFLICT:This workspace already has members' }
  # Everything is checked before anything is saved, so a refusal leaves the folder as it was.
  $name = ([string]$request.displayName).Trim()
  if (-not $name) { throw 'BAD_REQUEST:displayName is required' }
  $login = ([string]$request.loginName).Trim()
  if ($login -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$') {
    throw 'BAD_REQUEST:loginName is 3 to 32 letters, digits, dots, hyphens or underscores'
  }
  Assert-NewPassword ([string]$request.password)
  # The member is registered first and then appoints themselves, as the first administrator of
  # a workspace is appointed by a registered member (constraint member-admin).
  $member = Save-Record @{ entity='Member'; data=@{ displayName=$name; loginName=$login } }
  $memberId = [string]$member.record.id
  Save-Record @{ entity='Member'; memberId=$memberId; baseEventId=$member.headEventId; data=@{ id=$memberId; role='admin' } } | Out-Null
  $saved = Set-MemberPassword (Get-StoreState) $memberId $memberId ([string]$request.password) $false
  Save-Record @{ entity='WorkspaceSetting'; memberId=$memberId; data=@{ identityMode='login' } } | Out-Null
  $token = New-LoginSession $memberId 'password' (ConvertTo-InstantText $saved.record.passwordChangedAt)
  return @{ token=$token; memberId=$memberId }
}

# An administrator who logged in by Windows user enters their password before using their right.
function Invoke-Elevate($request, $session) {
  $request = ConvertTo-Plain $request
  if (-not $session) { throw 'BAD_REQUEST:Log in first' }
  $state = Get-StoreState
  $memberId = [string]$session.memberId
  $credential = Get-MemberCredentialEntry $state $memberId
  if (-not $credential) { throw 'BAD_REQUEST:You have no password yet. Ask another administrator for an initial password' }
  if (Get-CredentialLockEnd $credential) { throw 'BAD_REQUEST:This account is locked. Try again later, or ask an administrator to unlock it' }
  if (-not (Test-MemberPassword $credential ([string]$request.password))) {
    Add-LoginFailure $state $credential $memberId
    throw 'BAD_REQUEST:The password is wrong'
  }
  Clear-LoginFailures $state $credential $memberId
  $script:Elevated[[string]$session.tokenHash] = [DateTime]::UtcNow.AddMinutes($script:ElevateMinutes)
  return @{ elevated=$true }
}

# Using an administrator's right: a login by Windows user needs the password entered first.
function Assert-AdminAction($state, [string]$memberId) {
  if ($script:RecoveryMode) { return }
  # The files of other tools are read by the app itself when any member opens it (Schema v2
  # constraint data-exchange): no one is at the screen as the administrator then.
  if ($script:ExchangeReading) { return }
  $session = $script:RequestSession
  if ($session -and -not $session.elevated) { throw 'FORBIDDEN:Administrator password required' }
}

# A member changes their own password, giving the current one. A member without a password yet
# sets their first one themselves only while members are chosen on the screen.
function Set-OwnPassword($request) {
  $request = ConvertTo-Plain $request
  $memberId = [string]$request.memberId
  $state = Get-StoreState
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId] -or
      $state.records.Member[$memberId].record.active -eq $false) { throw 'BAD_REQUEST:An existing memberId is required' }
  $new = [string]$request.newPassword
  $credential = Get-MemberCredentialEntry $state $memberId
  if ($credential) {
    if (Get-CredentialLockEnd $credential) { throw 'BAD_REQUEST:This account is locked. Try again later, or ask an administrator to unlock it' }
    if (-not (Test-MemberPassword $credential ([string]$request.currentPassword))) {
      Add-LoginFailure $state $credential $memberId
      throw 'BAD_REQUEST:The current password is wrong'
    }
    if ($new -ceq [string]$request.currentPassword) { throw 'BAD_REQUEST:The new password must differ from the current one' }
  } elseif ((Get-IdentityMode $state) -eq 'login') {
    throw 'BAD_REQUEST:Ask an administrator for an initial password'
  }
  Assert-NewPassword $new
  $saved = Set-MemberPassword $state $memberId $memberId $new $false
  # The login this came with was made with the old password; it is replaced by one for the new.
  $token = $null
  if ($script:RequestSession) {
    Remove-LoginSession ([string]$script:RequestSession.token)
    $token = New-LoginSession $memberId 'password' (ConvertTo-InstantText $saved.record.passwordChangedAt)
  }
  return @{ token=$token }
}

function Assert-AccountAdmin($state, [string]$memberId) {
  if (-not (Test-MemberAdmin $state $memberId)) { throw 'BAD_REQUEST:Only an administrator can manage passwords' }
  Assert-AdminAction $state $memberId
}

# An administrator gives a member an initial password: the member changes it at the first login.
function Reset-MemberPassword($request) {
  $request = ConvertTo-Plain $request
  $memberId = [string]$request.memberId
  $targetId = [string]$request.targetMemberId
  $state = Get-StoreState
  Assert-AccountAdmin $state $memberId
  if (-not $targetId -or -not $state.records.Member[$targetId]) { throw 'BAD_REQUEST:An existing targetMemberId is required' }
  if ($targetId -eq $memberId -and -not $script:RecoveryMode -and (Get-MemberCredentialEntry $state $memberId)) {
    throw 'BAD_REQUEST:Change your own password in your own settings'
  }
  Assert-NewPassword ([string]$request.newPassword)
  Set-MemberPassword $state $targetId $memberId ([string]$request.newPassword) $true | Out-Null
  return @{ memberId=$targetId }
}

function Unlock-Member($request) {
  $request = ConvertTo-Plain $request
  $memberId = [string]$request.memberId
  $targetId = [string]$request.targetMemberId
  $state = Get-StoreState
  Assert-AccountAdmin $state $memberId
  $credential = Get-MemberCredentialEntry $state $targetId
  if (-not $credential) { throw 'BAD_REQUEST:This member has no password' }
  Write-MemberCredential $state $targetId $memberId @{ failedAttempts=0; lockedUntil=$null } | Out-Null
  return @{ memberId=$targetId }
}

# For the administrators' list of accounts: who has a password, who must change it, who is locked.
# Others are told only about themselves.
function Get-AccountStates($query) {
  $query = ConvertTo-Plain $query
  $memberId = [string]$query.memberId
  $state = Get-StoreState
  $accounts = @()
  if ($memberId -and $state.records.Member -and $state.records.Member[$memberId]) {
    $admin = Test-MemberAdmin $state $memberId
    foreach ($entry in $state.records.Member.Values) {
      $id = [string]$entry.record.id
      if (-not $admin -and $id -ne $memberId) { continue }
      $credential = Get-MemberCredentialEntry $state $id
      $lockEnd = Get-CredentialLockEnd $credential
      $accounts += ,@{ memberId=$id; hasPassword=[bool]$credential;
        mustChangePassword=[bool]($credential -and $credential.record.mustChangePassword -eq $true);
        locked=[bool]$lockEnd; lockedUntil=$(if ($lockEnd) { $lockEnd.ToString('o') } else { $null }) }
    }
  }
  return @{ accounts=$accounts }
}

# ---- checks run inside Save-RecordCore ---------------------------------------------------------

# A member whose role is "view only" changes nothing but their own settings (constraint member-role).
function Assert-CanWrite($state, [string]$memberId, [string]$entity) {
  if ($entity -in @('MemberPreference', 'MemberCredential')) { return }
  # While the workspace has no administrator, anyone appoints the first one - a member who only
  # views too, or a workspace of such members could never get one.
  if ($entity -eq 'Member' -and -not (Test-AnyAdmin $state)) { return }
  if (Test-MemberViewer $state $memberId) { throw 'BAD_REQUEST:This account can only view' }
}

# The language options, the rates, and which rate a title has: once the workspace has an
# administrator, only administrators change them (constraint member-admin).
function Assert-MasterData($state, [string]$memberId, [string]$entity) {
  if ($entity -notin @('LanguageOption', 'RateVersion', 'TitleRateAssignment', 'BudgetRevision')) { return }
  if (-not (Test-AnyAdmin $state)) { return }
  if (-not (Test-MemberAdmin $state $memberId)) {
    # A budget is an amount of money: confirming and revising one is the administrators' too
    # (constraint member-money).
    if ($entity -eq 'BudgetRevision') { throw 'BAD_REQUEST:Only an administrator can confirm or revise a budget' }
    throw 'BAD_REQUEST:Only an administrator can change languages and rates'
  }
  Assert-AdminAction $state $memberId
}

# ---- amounts of money (constraint member-money) -----------------------------------------------
# Rates, budgets and costs are read by administrators and by members who only view. A member
# who records and edits reads none of them. While the workspace has no administrator, everyone does.

$script:MoneyEntities = @('RateVersion', 'TitleRateAssignment', 'BudgetRevision')
$script:MoneyFigureKeys = @('budget', 'revisedBudget', 'actualCost')
$script:MoneyReportColumns = @('budget', 'actualCost')

function Test-SeesMoney($state, [string]$memberId) {
  if (-not (Test-AnyAdmin $state)) { return $true }
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) { return $false }
  return (Get-MemberRole $state.records.Member[$memberId].record) -cin @('admin', 'viewer')
}

# The kinds of summary report a member may open: all of them for those who read amounts, the
# meeting material alone for the others (the other kinds are reports of budgets and costs).
function Test-ReportKindOpen($state, [string]$memberId, $report) {
  return [bool]((Test-SeesMoney $state $memberId) -or ($report -and $report.scopeKind -ceq 'meeting'))
}

# A copy of a set of named values with the amounts of a ledger emptied. The original, which is
# the record kept in memory, is not touched.
function Copy-WithoutMoneyFigures($source) {
  $copy = [ordered]@{}
  foreach ($key in @($source.Keys)) { $copy[$key] = $source[$key] }
  foreach ($key in $script:MoneyFigureKeys) { if ($copy.Contains($key)) { $copy[$key] = $null } }
  foreach ($key in @('budgetIsEstimate', 'budgetIsPartial')) { if ($copy.Contains($key)) { $copy[$key] = $false } }
  return $copy
}

# A language row without its old hand-typed budget.
function Hide-LanguageRowMoney($entry) {
  if ($null -eq $entry.record.budget) { return $entry }
  $copy = @{}
  foreach ($key in @($entry.Keys)) { $copy[$key] = $entry[$key] }
  $record = [ordered]@{}
  foreach ($key in @($entry.record.Keys)) { $record[$key] = $entry.record[$key] }
  $record['budget'] = $null
  $copy.record = $record
  return $copy
}

# A submitted version of a weekly report without the amounts of its ledger.
function Hide-WeeklyMoney($record) {
  if (-not $record -or -not $record.sections) { return $record }
  $copy = [ordered]@{}
  foreach ($key in @($record.Keys)) { $copy[$key] = $record[$key] }
  $copy['sections'] = @(foreach ($section in @($record.sections)) {
    $plain = [ordered]@{}
    foreach ($key in @($section.Keys)) { $plain[$key] = $section[$key] }
    if ($section.ledger) {
      $ledger = Copy-WithoutMoneyFigures $section.ledger
      $ledger['rows'] = @(foreach ($row in @($section.ledger.rows)) { Copy-WithoutMoneyFigures $row })
      $plain['ledger'] = $ledger
    }
    $plain
  })
  return $copy
}

# The pages of a finalized report without amounts: a table loses its columns of money, the
# chart of hours and budget keeps its hours.
function Hide-ReportPagesMoney($record) {
  if (-not $record -or -not $record.pages) { return $record }
  $copy = [ordered]@{}
  foreach ($key in @($record.Keys)) { $copy[$key] = $record[$key] }
  $copy['pages'] = @(foreach ($page in @($record.pages)) {
    if ($page -isnot [System.Collections.IDictionary]) { $page; continue }
    $plain = [ordered]@{}
    foreach ($key in @($page.Keys)) { $plain[$key] = $page[$key] }
    if ($page.type -eq 'table' -and $page.columns) {
      $keep = @(for ($at = 0; $at -lt @($page.columns).Count; $at++) { if (@($page.columns)[$at] -cnotin $script:MoneyReportColumns) { $at } })
      $plain['columns'] = @(foreach ($at in $keep) { @($page.columns)[$at] })
      $plain['rows'] = @(foreach ($row in @($page.rows)) {
        $line = [ordered]@{}
        foreach ($key in @($row.Keys)) { $line[$key] = $row[$key] }
        $line['cells'] = @(foreach ($at in $keep) { @($row.cells)[$at] })
        $line
      })
    } elseif ($page.type -eq 'chart' -and $page.chart -eq 'costChart') {
      $plain['rows'] = @(foreach ($row in @($page.rows)) {
        $line = [ordered]@{}
        foreach ($key in @($row.Keys)) { $line[$key] = $row[$key] }
        if ($row.bar -is [System.Collections.IDictionary]) { $line['bar'] = Copy-WithoutMoneyFigures $row.bar }
        $line
      })
      if ($page.scale -is [System.Collections.IDictionary]) {
        $scale = [ordered]@{}
        foreach ($key in @($page.scale.Keys)) { $scale[$key] = $page.scale[$key] }
        if ($scale.Contains('money')) { $scale['money'] = 0 }
        $plain['scale'] = $scale
      }
    }
    $plain
  })
  return $copy
}

# A member as others may read it. Where a login is required, the login name and the Windows user
# name of someone else are left out for a reader who is not an administrator. The record kept in
# memory is not touched: the reader gets a copy.
function Hide-MemberAccountNames($state, $entry, [string]$readerId) {
  if ((Get-IdentityMode $state) -ne 'login') { return $entry }
  if ([string]$entry.record.id -eq $readerId -or (Test-MemberAdmin $state $readerId)) { return $entry }
  $copy = @{}
  foreach ($key in @($entry.Keys)) { $copy[$key] = $entry[$key] }
  $record = [ordered]@{}
  foreach ($key in @($entry.record.Keys)) { $record[$key] = $entry.record[$key] }
  $record['loginName'] = $null
  $record['windowsUserName'] = $null
  $copy.record = $record
  return $copy
}

function Assert-MemberCredentialRecord($state, $record, $current) {
  if (-not $script:CredentialWrite) { throw 'BAD_REQUEST:Passwords are set on their own screen' }
  if ($current) { $record.memberId = $current.record.memberId }
  elseif (-not $record.memberId -or -not $state.records.Member[[string]$record.memberId]) { throw 'BAD_REQUEST:An existing memberId is required' }
  elseif (Get-MemberCredentialEntry $state ([string]$record.memberId)) { throw 'CONFLICT:This member already has a password record' }
}

function Assert-WorkspaceSettingRecord($state, $record, $current, [string]$memberId) {
  if (-not (Test-MemberAdmin $state $memberId)) { throw 'BAD_REQUEST:Only an administrator can change the workspace settings' }
  Assert-AdminAction $state $memberId
  if (-not $current -and (Get-WorkspaceSetting $state)) { throw 'CONFLICT:Workspace settings already exist' }
  if ($record.identityMode -cnotin @('choose', 'login')) { throw 'BAD_REQUEST:identityMode is choose or login' }
  # Schema v2 constraint work-folder-root: where the folders of the titles are kept.
  $record.workFolderRoot = ConvertTo-WorkFolderRoot $record.workFolderRoot $(if ($current) { $current.record.workFolderRoot } else { $null })
  $wasLogin = [bool]($current -and $current.record.identityMode -cin @('login', 'windows'))
  if ($record.identityMode -eq 'login' -and -not $wasLogin) {
    # The administrator who makes logging in required must be able to log in, or the switch
    # would lock them out.
    $mine = $state.records.Member[$memberId].record
    $credential = Get-MemberCredentialEntry $state $memberId
    if (-not $mine.loginName -or -not $credential -or $credential.record.mustChangePassword -eq $true) {
      throw 'BAD_REQUEST:Set your own login name and password before requiring login'
    }
  }
}

# The login name and the role of a member, set before the permission checks. role and isAdmin
# say the same thing: a save may name either.
function Set-MemberAccountFields($state, $record, $before, $patch, [string]$id) {
  $login = ([string]$record.loginName).Trim()
  if ($login) {
    if ($login -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$') {
      throw 'BAD_REQUEST:loginName is 3 to 32 letters, digits, dots, hyphens or underscores'
    }
    if ($state.records.Member) {
      foreach ($entry in $state.records.Member.Values) {
        if ([string]$entry.record.id -ne $id -and
            [string]::Equals(([string]$entry.record.loginName).Trim(), $login, [StringComparison]::OrdinalIgnoreCase)) {
          throw 'BAD_REQUEST:This login name belongs to another member'
        }
      }
    }
    $record.loginName = $login
  } else { $record.loginName = $null }
  $roleBefore = if ($before) { Get-MemberRole $before } else { $null }
  if ($patch.ContainsKey('role')) { $role = [string]$record.role }
  elseif ($patch.ContainsKey('isAdmin')) {
    $role = if ($record.isAdmin -eq $true) { 'admin' } elseif ($roleBefore -eq 'viewer') { 'viewer' } else { 'member' }
  } else { $role = if ($roleBefore) { $roleBefore } else { 'member' } }
  if ($role -cnotin $script:MemberRoles) { throw 'BAD_REQUEST:Invalid value for role (member | admin | viewer)' }
  $record.role = $role
  $record.isAdmin = ($role -eq 'admin')
}

# Run for every save of a Member, after its fields were set and the first-administrator rule was
# checked. $before: the record as it was, or nothing for a new member.
function Assert-MemberManagement($state, $record, $before, [string]$memberId) {
  $isAdmin = Test-MemberAdmin $state $memberId
  # What of this save only an administrator may do: adding a member, stopping or resuming one,
  # their login name, their Windows user, their role, and the name of someone else.
  $managed = -not $before
  $flagged = $false
  if ($before) {
    $stopped = ($record.active -eq $false) -ne ($before.active -eq $false)
    $relinked = [string]$record.windowsUserName -ne [string]$before.windowsUserName -or [string]$record.loginName -ne [string]$before.loginName
    $renamed = [string]$record.displayName -ne [string]$before.displayName
    $recast = (Get-MemberRole $record) -ne (Get-MemberRole $before)
    $managed = $stopped -or $relinked -or $recast -or ($renamed -and [string]$record.id -ne $memberId)
    $flagged = ($record.canViewConfidential -eq $true) -ne ($before.canViewConfidential -eq $true)
  }
  if (Test-AnyAdmin $state) {
    if ($managed -and -not $isAdmin) { throw 'BAD_REQUEST:Only an administrator can add or change members' }
    if ($isAdmin -and ($managed -or $flagged)) { Assert-AdminAction $state $memberId }
  }
  # The workspace keeps at least one administrator who can use it.
  if ($before -and $before.isAdmin -eq $true -and $before.active -ne $false -and
      ($record.isAdmin -ne $true -or $record.active -eq $false)) {
    $others = 0
    foreach ($entry in $state.records.Member.Values) {
      if ([string]$entry.record.id -ne [string]$record.id -and $entry.record.isAdmin -eq $true -and $entry.record.active -ne $false) { $others++ }
    }
    if ($others -eq 0) { throw 'BAD_REQUEST:The last administrator cannot be stopped or demoted' }
  }
}
