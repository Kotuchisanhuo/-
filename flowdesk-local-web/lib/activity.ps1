# Schema v2 constraint activity-feed: what other members changed on the rows of the overview.
# Nothing is stored for the list itself. It is read from the saved versions of each row: a
# version is compared with the one it was made from. Only "seen through when" is stored, in the
# settings of each member (constraint member-preference).

$script:ActivityDays = 30
$script:ActivityLimit = 200
# Fields that say nothing to a reader: record keeping, the order of rows, and the two dates
# that are reported as an event of their own (archived, restored, deleted).
$script:ActivitySkippedFields = @('id', 'sortOrder', 'createdAt', 'createdByMemberId', 'updatedAt', 'updatedByMemberId',
  'archivedAt', 'deletedAt')

function Get-ActivityRowName($state, [string]$entity, $record) {
  if ($entity -ne 'LanguageRow') { return [string]$record.name }
  $optionId = [string]$record.languageOptionId
  if ($optionId -and $state.records.LanguageOption -and $state.records.LanguageOption[$optionId]) {
    return [string]$state.records.LanguageOption[$optionId].record.label
  }
  return ''
}

# The names of the rows above a row, from the title down. A row above that was deleted is still named.
function Get-ActivityPath($state, [string]$entity, $record) {
  $names = @()
  while ($true) {
    $aboveEntity = $script:StoreHierarchy[$entity].parent
    if (-not $aboveEntity) { break }
    $aboveId = [string]$record[$script:StoreHierarchy[$entity].parentKey]
    if (-not $aboveId) { break }
    $above = $null
    if ($state.records[$aboveEntity]) { $above = $state.records[$aboveEntity][$aboveId] }
    if (-not $above) { $above = $state.deleted["$aboveEntity|$aboveId"] }
    if (-not $above) { break }
    $names = @(Get-ActivityRowName $state $aboveEntity $above.record) + $names
    $entity = $aboveEntity
    $record = $above.record
  }
  return ,$names
}

# The settings record of a member, or nothing. If two were ever made at the same moment on two
# PCs, the older one is the one that counts.
function Get-MemberPreference($state, [string]$memberId) {
  $found = $null
  if (-not $state.records.MemberPreference) { return $found }
  foreach ($entry in $state.records.MemberPreference.Values) {
    if ([string]$entry.record.memberId -ne $memberId) { continue }
    if (-not $found -or [string]$entry.record.createdAt -lt [string]$found.record.createdAt) { $found = $entry }
  }
  return $found
}

function ConvertTo-ActivityInstant([string]$value) {
  $parsed = [DateTime]::MinValue
  if (-not $value -or -not [DateTime]::TryParse($value, [Globalization.CultureInfo]::InvariantCulture,
      [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) { return $null }
  return $parsed.ToUniversalTime()
}

# The updates of the last days by other members, newest first, on the titles the member can see.
function Get-RecentActivity($query) {
  $query = ConvertTo-Plain $query
  $memberId = [string]$query.memberId
  $state = Get-StoreState
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  if ($state.partial) {
    # Just after a start the earlier versions of the records are still being read (lib/store.ps1).
    # The bell is not worth holding up the server for: it is told to ask again.
    if ($script:StoreHistoryAside -and -not (Test-StoreHistoryReady)) {
      return @{ events=@(); seenThrough=$null; days=$script:ActivityDays; limit=$script:ActivityLimit; pending=$true }
    }
    Complete-StateHistory $state
  }
  $visible = Get-VisibleTitleIds $state $memberId 'view'
  $since = [DateTime]::UtcNow.AddDays(-$script:ActivityDays)
  # A version of long ago is told by the day its moment begins with, without reading the moment:
  # after a year nearly all of them are (2026-12-16: 43,000 versions of 320 rows took a second,
  # every two minutes). A day earlier than the oldest that counts, for moments of other zones.
  $sinceDay = $since.AddDays(-1).ToString('yyyy-MM-dd')
  $found = New-Object System.Collections.ArrayList
  foreach ($key in @($state.history.Keys)) {
    $entity = ([string]$key).Split('|')[0]
    if (-not $script:StoreHierarchy.ContainsKey($entity)) { continue }
    $recent = $false
    foreach ($version in $state.history[$key]) {
      $moment = [string]$version.occurredAt
      if ($moment.Length -lt 10 -or $moment[4] -ne '-' -or [string]::CompareOrdinal($moment, $sinceDay) -ge 0) { $recent = $true; break }
    }
    if (-not $recent) { continue }
    $fields = @($script:StoreSchema.entities[$entity].fields | ForEach-Object key)
    $skipped = @($script:ActivitySkippedFields) + @($script:StoreDerivedFields[$entity])
    $aboveKey = $script:StoreHierarchy[$entity].parentKey
    $versions = @($state.history[$key])
    $byId = @{}
    foreach ($version in $versions) { $byId[[string]$version.eventId] = $version }
    foreach ($version in $versions) {
      if ([string]$version.actorMemberId -eq $memberId) { continue }
      # What an import saved is not an update to tell the others about (constraint data-import).
      if ([string]$version.origin -eq 'import') { continue }
      $moment = [string]$version.occurredAt
      if ($moment.Length -ge 10 -and $moment[4] -eq '-' -and [string]::CompareOrdinal($moment, $sinceDay) -lt 0) { continue }
      $at =ConvertTo-ActivityInstant ([string]$version.occurredAt)
      if ($null -eq $at -or $at -lt $since) { continue }
      $recordId = [string]$version.recordId
      $titleId = if ($entity -eq 'Title') { $recordId } else { [string]$version.titleId }
      if (-not $visible.Contains($titleId)) { continue }
      $record = $version.record
      $before = $null
      foreach ($parentId in @($version.parents)) {
        if ($parentId -and $byId[[string]$parentId]) { $before = $byId[[string]$parentId].record; break }
      }
      $items = @()
      if ($null -eq $before) {
        $items += ,@{ kind='created' }
      } elseif ($record.deletedAt -and -not $before.deletedAt) {
        $items += ,@{ kind='deleted' }
      } else {
        if ($record.archivedAt -and -not $before.archivedAt) { $items += ,@{ kind='archived' } }
        if (-not $record.archivedAt -and $before.archivedAt) { $items += ,@{ kind='restored' } }
        foreach ($field in $fields) {
          if ($field -in $skipped) { continue }
          if (Test-SameValue ($before[$field]) ($record[$field])) { continue }
          if ($field -eq $aboveKey) { $items += ,@{ kind='moved' }; continue }
          $items += ,@{ kind='changed'; field=$field; before=$before[$field]; after=$record[$field] }
        }
      }
      if ($items.Count -eq 0) { continue }
      $name = Get-ActivityRowName $state $entity $record
      # The function hands back the list as one value, so it is not wrapped again here.
      $path = Get-ActivityPath $state $entity $record
      $exists = [bool]($state.records[$entity] -and $state.records[$entity][$recordId])
      foreach ($item in $items) {
        $entry = @{ id="$($version.eventId)|$recordId|$($item.kind)|$($item.field)"; at=$at.ToString('o');
          actorMemberId=[string]$version.actorMemberId; entity=$entity; recordId=$recordId; titleId=$titleId;
          name=$name; path=$path; exists=$exists; kind=$item.kind }
        if ($item.kind -eq 'changed') {
          $entry.field = $item.field
          $entry.before = $item.before
          $entry.after = $item.after
        }
        [void]$found.Add($entry)
      }
    }
  }
  $sorted = @($found | Sort-Object @{ Expression={ $_.at }; Descending=$true }, @{ Expression={ $_.id } })
  if ($sorted.Count -gt $script:ActivityLimit) { $sorted = @($sorted[0..($script:ActivityLimit - 1)]) }
  $preference = Get-MemberPreference $state $memberId
  $seenThrough = if ($preference) { $preference.record.notificationsSeenThrough } else { $null }
  if ($seenThrough -is [datetime]) { $seenThrough = $seenThrough.ToUniversalTime().ToString('o') }
  return @{ events=$sorted; seenThrough=$seenThrough; days=$script:ActivityDays; limit=$script:ActivityLimit }
}

# Everything up to the given moment counts as seen by the member. The moment never moves back,
# and never lies in the future.
function Set-ActivitySeen($request) {
  $request = ConvertTo-Plain $request
  $memberId = [string]$request.memberId
  $state = Get-StoreState
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  $moment = ConvertTo-ActivityInstant ([string]$request.seenThrough)
  if ($null -eq $moment) { throw 'BAD_REQUEST:seenThrough must be a date and time' }
  $now = [DateTime]::UtcNow
  if ($moment -gt $now) { $moment = $now }
  $preference = Get-MemberPreference $state $memberId
  if ($preference) {
    $saved = ConvertTo-ActivityInstant ([string]$preference.record.notificationsSeenThrough)
    if ($null -ne $saved -and $saved -ge $moment) { return @{ seenThrough=$saved.ToString('o') } }
    Save-Record @{ entity='MemberPreference'; memberId=$memberId; baseEventId=$preference.headEventId;
      data=@{ id=$preference.record.id; notificationsSeenThrough=$moment.ToString('o') } } | Out-Null
  } else {
    Save-Record @{ entity='MemberPreference'; memberId=$memberId;
      data=@{ memberId=$memberId; notificationsSeenThrough=$moment.ToString('o') } } | Out-Null
  }
  return @{ seenThrough=$moment.ToString('o') }
}
