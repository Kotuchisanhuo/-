# Weekly report. The figures of the ledger (status, progress, hours, budgets, cost) are the ones the
# overview shows; the page reads them from the overview's data and this file does not work them out
# again. What belongs to the weekly report alone is kept here: the hours and the change of progress
# of one week, the task comments, the submitted versions of a title and each member's weekly total
# of indirect work. The rules are Schema v2 constraints weekly-ledger-values, weekly-note-default,
# weekly-submission-scope and weekly-indirect-owner.

# Numbers read from JSON arrive as Int32, Int64, Double or Decimal; old records may hold text.
function ConvertTo-WeeklyNumber($value) {
  if ($value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal]) { return [double]$value }
  if ($value -is [string] -and $value) {
    $parsed = [double]0
    if ([double]::TryParse($value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsed)) {
      return $parsed
    }
  }
  return $null
}

function New-WeeklyScope($title, [bool]$canEdit, [datetime]$start) {
  $culture = [Globalization.CultureInfo]::InvariantCulture
  return @{ titleId=[string]$title.id; titleName=$title.name; canEdit=$canEdit;
    start=$start; end=$start.AddDays(6); weekStartDate=$start.ToString('yyyy-MM-dd', $culture);
    weekEndDate=$start.AddDays(6).ToString('yyyy-MM-dd', $culture) }
}

function Get-WeeklyScope($query, $state) {
  $start = Get-WeekStartDate $query.weekStartDate
  $titleId = [string]$query.titleId
  if (-not $titleId) { throw 'BAD_REQUEST:titleId is required' }
  if (-not $state.records.Title -or -not $state.records.Title[$titleId]) { return $null }
  $title = $state.records.Title[$titleId].record
  $titleId = [string]$title.id
  $actor = [string]$query.memberId
  $visible = Get-VisibleTitleIds $state $actor 'view'
  if (-not $visible.Contains($titleId)) { return $null }
  $editable = Get-VisibleTitleIds $state $actor 'edit'
  return (New-WeeklyScope $title $editable.Contains($titleId) $start)
}

# The records of each title that the weekly report reads, grouped once per request.
function Get-WeeklyRecordsByTitle($state) {
  $groups = @{}
  foreach ($entity in @('Version', 'Task', 'LanguageRow', 'DailyWorkEntry', 'WeeklyNote', 'WeeklySubmission',
      'TitleRateAssignment', 'BudgetRevision')) {
    if (-not $state.records[$entity]) { continue }
    foreach ($entry in $state.records[$entity].Values) {
      $titleId = [string]$entry.titleId
      if (-not $titleId) { continue }
      if (-not $groups.ContainsKey($titleId)) { $groups[$titleId] = @{} }
      if (-not $groups[$titleId].ContainsKey($entity)) {
        $groups[$titleId][$entity] = New-Object 'System.Collections.Generic.List[object]'
      }
      $groups[$titleId][$entity].Add($entry)
    }
  }
  return $groups
}

function Get-WeeklySorted($nodes) {
  return @($nodes | Sort-Object { [double](ConvertTo-WeeklyNumber $_.record.sortOrder) }, { [string]$_.name }, { [string]$_.record.id })
}

# What the weekly report itself knows about one title and week: the hours of the week per language
# row, the change of progress within the week, and per task the comment and the daily records.
function New-WeeklyDraft($state, $scope, $records = $null) {
  if ($null -eq $records) { $records = (Get-WeeklyRecordsByTitle $state)[$scope.titleId] }
  if ($null -eq $records) { $records = @{} }
  $titleId = $scope.titleId

  $versions = @{}
  foreach ($entry in $records.Version) {
    $versions[[string]$entry.record.id] = @{ record=$entry.record; name=$entry.record.name;
      tasks=(New-Object 'System.Collections.Generic.List[object]') }
  }
  $tasks = @{}
  foreach ($entry in $records.Task) {
    $version = $versions[[string]$entry.record.versionId]
    if (-not $version) { continue }
    $node = @{ record=$entry.record; name=$entry.record.name; version=$version; note=$null;
      rows=(New-Object 'System.Collections.Generic.List[object]');
      records=(New-Object 'System.Collections.Generic.List[object]') }
    $tasks[[string]$entry.record.id] = $node
    $version.tasks.Add($node)
  }
  $languages = @{}
  $optionIds = @{}
  foreach ($entry in $records.LanguageRow) {
    $task = $tasks[[string]$entry.record.taskId]
    if (-not $task) { continue }
    $label = $null
    if ($state.records.LanguageOption) { $label = $state.records.LanguageOption[[string]$entry.record.languageOptionId].record.label }
    $optionIds[[string]$entry.record.languageOptionId] = $true
    $node = @{ record=$entry.record; name=$label; task=$task; weekMinutes=[long]0; changedInWeek=$false;
      endKey=''; endProgress=$null; startKey=''; startProgress=$null }
    $languages[[string]$entry.record.id] = $node
    $task.rows.Add($node)
  }

  # Everything the figures of the overview depend on. A submitted version keeps the token made from
  # this list, so a later draft with the same list has nothing new to submit.
  $stateKey = New-Object 'System.Collections.Generic.List[string]'
  if ($state.records.Title -and $state.records.Title[$titleId]) { $stateKey.Add("Title|$titleId|$($state.records.Title[$titleId].headEventId)") }
  foreach ($entity in @('Version', 'Task', 'LanguageRow', 'BudgetRevision', 'TitleRateAssignment')) {
    foreach ($entry in $records[$entity]) { $stateKey.Add("$entity|$($entry.record.id)|$($entry.headEventId)") }
  }
  if ($state.records.LanguageOption) {
    foreach ($optionId in @($optionIds.Keys)) {
      $option = $state.records.LanguageOption[$optionId]
      if ($option) { $stateKey.Add("LanguageOption|$optionId|$($option.headEventId)") }
    }
  }

  $total = [long]0
  $unlinked = 0
  $unlinkedMinutes = [long]0
  foreach ($entry in $records.DailyWorkEntry) {
    $work = $entry.record
    # Schema v2 constraint daily-work-submit: a draft counts neither as hours nor as progress.
    if ($work.kind -ne 'direct' -or $work.voidedAt -or $work.status -ne 'submitted') { continue }
    $date = ConvertTo-CalendarDate $work.workDate
    if ($null -eq $date) { continue }
    $minutes = [long]0
    if (-not [long]::TryParse([string]$work.minutes, [ref]$minutes) -or $minutes -lt 0 -or $minutes -gt [int]::MaxValue) { continue }
    $stateKey.Add("DailyWorkEntry|$($work.languageRowId)|$($work.workDate)|$minutes")
    if ($date -gt $scope.end) { continue }
    $inWeek = $date -ge $scope.start
    $row = $languages[[string]$work.languageRowId]
    if (-not $row) {
      if ($inWeek) { $unlinked++; $unlinkedMinutes += $minutes }
      continue
    }
    if ($null -ne $work.progressAtWorkDate -and $null -ne $work.proposedTotalAtWorkDate) {
      # The progress on the newest daily record up to the end of the week, and on the newest one before the week.
      $key = Get-DailyWorkOrderKey $work
      if ([string]::CompareOrdinal($key, $row.endKey) -gt 0) {
        $row.endKey = $key
        $row.endProgress = ConvertTo-WeeklyNumber $work.progressAtWorkDate
      }
      if ($inWeek) { $row.changedInWeek = $true }
      elseif ([string]::CompareOrdinal($key, $row.startKey) -gt 0) {
        $row.startKey = $key
        $row.startProgress = ConvertTo-WeeklyNumber $work.progressAtWorkDate
      }
    }
    if (-not $inWeek) { continue }
    $memberName = $null
    if ($state.records.Member) { $memberName = $state.records.Member[[string]$work.memberMemberId].record.displayName }
    $row.task.records.Add([ordered]@{ id=$work.id; workDate=$work.workDate; memberId=$work.memberMemberId;
      languageRowId=$row.record.id; memberName=$memberName; languageName=$row.name;
      minutes=$minutes; completedToday=$work.completedToday })
    $row.weekMinutes += $minutes
    $total += $minutes
  }

  foreach ($entry in $records.WeeklyNote) {
    if ($entry.record.weekStartDate -ne $scope.weekStartDate) { continue }
    $task = $tasks[[string]$entry.record.taskId]
    if (-not $task) { continue }
    if ($task.note) { throw 'CONFLICT:Multiple notes exist for one task and week' }
    $task.note = $entry
  }

  $taskList = New-Object 'System.Collections.Generic.List[object]'
  $rowList = New-Object 'System.Collections.Generic.List[object]'
  foreach ($version in (Get-WeeklySorted $versions.Values)) {
    foreach ($task in (Get-WeeklySorted $version.tasks)) {
      $taskArchived = [bool]$version.record.archivedAt -or [bool]$task.record.archivedAt
      # An archived task stays in the report of a week only while it has work or a comment in that week.
      if ($taskArchived -and -not $task.records.Count -and -not $task.note) { continue }
      $taskMinutes = [long]0
      foreach ($record in $task.records) { $taskMinutes += $record.minutes }
      # Without a saved comment the task's topic stands in for it (Schema v2 constraint weekly-note-default).
      $noteText = if ($task.note) { [string]$task.note.record.text } else { [string]$task.record.topic }
      $taskList.Add([ordered]@{ taskId=$task.record.id; taskName=$task.name; versionId=$version.record.id;
        versionName=$version.name; archived=$taskArchived; minutes=$taskMinutes; note=$task.note; noteText=$noteText;
        noteFromTopic=(-not $task.note -and [bool]$noteText);
        records=@($task.records | Sort-Object { $_.workDate }, { $_.id }) })
      foreach ($row in (Get-WeeklySorted $task.rows)) {
        $change = $null
        if ($row.changedInWeek -and $row.startKey -and $null -ne $row.endProgress -and $null -ne $row.startProgress) {
          $change = [math]::Round($row.endProgress - $row.startProgress, 1)
        }
        if ($row.weekMinutes -gt 0 -or $null -ne $change) {
          $rowList.Add([ordered]@{ id=$row.record.id; taskId=$task.record.id; weekMinutes=$row.weekMinutes;
            progressChangeInWeek=$change })
        }
      }
    }
  }
  $stateLines = $stateKey.ToArray()
  [Array]::Sort($stateLines, [StringComparer]::Ordinal)
  return @{ titleId=$titleId; titleName=$scope.titleName; weekStartDate=$scope.weekStartDate; weekEndDate=$scope.weekEndDate;
    totalMinutes=$total; unlinkedCount=$unlinked; unlinkedMinutes=$unlinkedMinutes; canEdit=$scope.canEdit;
    tasks=$taskList.ToArray(); languageRows=$rowList.ToArray(); stateKey=$stateLines }
}

# The submitted versions of one title and week: versions of the whole title first (newest first),
# then the personal versions kept from older data.
function Get-WeeklyVersions($entries, $scope) {
  $versions = @()
  foreach ($entry in $entries) {
    $record = $entry.record
    if ($entry.titleId -eq $scope.titleId -and $record.titleId -eq $scope.titleId -and
        $record.weekStartDate -eq $scope.weekStartDate -and $record.version -gt 0) { $versions += ,$record }
  }
  if (-not $versions.Count) { return }
  $versions | Sort-Object @{ Expression={ [bool]$_.memberId } },
    @{ Expression={ [int]$_.version }; Descending=$true }, @{ Expression={ $_.id } }
}

function Get-WeeklyVersionList($versions) {
  return @(foreach ($version in $versions) {
    $section = @($version.sections)[0]
    @{ id=$version.id; version=$version.version; submittedAt=$version.submittedAt;
      memberId=$version.memberId; memberName=$section.targetMemberName;
      submittedByName=$section.submittedByName }
  })
}

# What a submitted version keeps of a title from this file: for each task the hours of the week,
# the comment and the daily records. The ledger rows are added from the submission itself.
function New-WeeklySnapshotSection($draft) {
  $tasks = @(foreach ($task in $draft.tasks) {
    [ordered]@{ taskId=$task.taskId; taskName=$task.taskName; versionId=$task.versionId; versionName=$task.versionName;
      minutes=$task.minutes; noteText=[string]$task.noteText; records=$task.records }
  })
  return [ordered]@{ titleId=$draft.titleId; titleName=$draft.titleName; weekEndDate=$draft.weekEndDate;
    totalMinutes=$draft.totalMinutes;
    unlinkedCount=$draft.unlinkedCount; unlinkedMinutes=$draft.unlinkedMinutes; tasks=$tasks }
}

# One token for the whole content of a draft: the week's own data and the state of every record
# the overview figures are made from.
function Get-WeeklyDraftToken($draft) {
  $content = [ordered]@{ section=(New-WeeklySnapshotSection $draft); languageRows=$draft.languageRows; state=$draft.stateKey }
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $json = ConvertTo-Json -InputObject $content -Depth 30 -Compress
    return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($json))).Replace('-', '')
  } finally { $sha.Dispose() }
}

# Adds the version history and the token that a submission has to send back.
function Complete-WeeklyDraft($draft, $scope, $submissions) {
  $versions = @(Get-WeeklyVersions $submissions $scope)
  $draft.versions = @(Get-WeeklyVersionList $versions)
  $token = Get-WeeklyDraftToken $draft
  $draft.Remove('stateKey')
  $latest = $null
  foreach ($version in $versions) { if (-not $version.memberId) { $latest = $version; break } }
  $draft.latestVersion = if ($latest) { [int]$latest.version } else { 0 }
  $draft.changedSinceLatest = (-not $latest -or @($latest.sections)[0].contentToken -ne $token)
  $draft.draftToken = if ($scope.canEdit) { $token } else { $null }
  return $draft
}

function Get-WeeklyDraft($query) {
  $state = Get-StoreState
  $scope = Get-WeeklyScope $query $state
  if (-not $scope) { return $null }
  $records = (Get-WeeklyRecordsByTitle $state)[$scope.titleId]
  if ($null -eq $records) { $records = @{} }
  return (Complete-WeeklyDraft (New-WeeklyDraft $state $scope $records) $scope $records.WeeklySubmission)
}

# The ledger a submission sends is what the page showed: the overview's figures, named with the
# derived fields of Schema v2, plus the two values of the week. It is checked and copied key by key,
# so a version holds nothing but ledger rows of its own title. The volume came later (2026-11-30):
# a version submitted before, or from a page of before, holds none.
$script:WeeklyFigureKeys = @('volume', 'plannedHours', 'actualMinutes', 'remainingHours', 'budget', 'revisedBudget', 'actualCost',
  'progressPercent', 'progressCompletedCount', 'progressTotalCount', 'weekMinutes', 'progressChangeInWeek')

function Test-WeeklyNumber($value) {
  return ($null -eq $value -or $value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal])
}

function Copy-WeeklyFigures($source, $target) {
  foreach ($key in $script:WeeklyFigureKeys) {
    if (-not (Test-WeeklyNumber $source[$key])) { throw 'BAD_REQUEST:Invalid weekly ledger' }
    $target[$key] = $source[$key]
  }
  $target['budgetIsEstimate'] = ($source.budgetIsEstimate -eq $true)
  $target['budgetIsPartial'] = ($source.budgetIsPartial -eq $true)
}

# seesMoney: whether the member who submits reads amounts. A version submitted by one who does
# not holds none, whatever was sent (constraint member-money).
function ConvertTo-WeeklyLedger($ledger, $state, [string]$titleId, [bool]$seesMoney = $true) {
  if ($ledger -isnot [System.Collections.IDictionary] -or $ledger.rows -isnot [array] -or $ledger.rows.Count -gt 5000) {
    throw 'BAD_REQUEST:ledger with rows is required'
  }
  $result = [ordered]@{}
  Copy-WeeklyFigures $ledger $result
  if (-not $seesMoney) { $result = Copy-WithoutMoneyFigures $result }
  $rows = @(foreach ($row in $ledger.rows) {
    if ($row -isnot [System.Collections.IDictionary] -or $row.kind -isnot [string] -or
        $row.kind -cnotin @('Version', 'Task', 'LanguageRow') -or $row.id -isnot [string]) { throw 'BAD_REQUEST:Invalid weekly ledger' }
    $entry = $null
    if ($state.records[$row.kind]) { $entry = $state.records[$row.kind][$row.id] }
    if (-not $entry -or $entry.titleId -ne $titleId) { throw 'BAD_REQUEST:Weekly ledger rows must belong to the title' }
    foreach ($key in @('parentId', 'name', 'status')) {
      if ($null -ne $row[$key] -and $row[$key] -isnot [string]) { throw 'BAD_REQUEST:Invalid weekly ledger' }
    }
    $item = [ordered]@{ kind=$row.kind; id=$entry.record.id; parentId=$row.parentId; name=$row.name;
      status=$row.status; archived=($row.archived -eq $true) }
    Copy-WeeklyFigures $row $item
    if ($seesMoney) { $item } else { Copy-WithoutMoneyFigures $item }
  })
  $result['rows'] = $rows
  return $result
}

# Indirect work is not part of a title. Each member has a weekly total: the live one from the daily
# records and the one that member submitted (WeeklyIndirectSubmission).
function Get-WeeklyIndirectMinutes($state, [datetime]$start) {
  $end = $start.AddDays(6)
  $byMember = @{}
  if (-not $state.records.DailyWorkEntry) { return $byMember }
  foreach ($entry in $state.records.DailyWorkEntry.Values) {
    $work = $entry.record
    # Only submitted records count (Schema v2 constraint daily-work-submit).
    if ($entry.titleId -or $work.kind -ne 'indirect' -or $work.voidedAt -or $work.status -ne 'submitted') { continue }
    $date = ConvertTo-CalendarDate $work.workDate
    if ($null -eq $date -or $date -lt $start -or $date -gt $end) { continue }
    $minutes = [long]0
    if (-not [long]::TryParse([string]$work.minutes, [ref]$minutes) -or $minutes -lt 0 -or $minutes -gt [int]::MaxValue) { continue }
    $key = [string]$work.memberMemberId
    if (-not $byMember.ContainsKey($key)) { $byMember[$key] = @{ minutes=[long]0; count=0 } }
    $byMember[$key].minutes += $minutes
    $byMember[$key].count++
  }
  return $byMember
}

function Get-WeeklyIndirectLatest($state, [string]$week) {
  $latest = @{}
  if (-not $state.records.WeeklyIndirectSubmission) { return $latest }
  foreach ($entry in $state.records.WeeklyIndirectSubmission.Values) {
    $record = $entry.record
    if ($record.weekStartDate -ne $week -or $record.version -lt 1) { continue }
    $key = [string]$record.memberId
    if (-not $latest.ContainsKey($key) -or [int]$record.version -gt [int]$latest[$key].version) { $latest[$key] = $record }
  }
  return $latest
}

function Get-WeeklyIndirect($state, [datetime]$start, [string]$week) {
  $live = Get-WeeklyIndirectMinutes $state $start
  $latest = Get-WeeklyIndirectLatest $state $week
  $ids = @{}
  foreach ($key in $live.Keys) { $ids[[string]$key] = $true }
  foreach ($key in $latest.Keys) { $ids[[string]$key] = $true }
  $total = [long]0
  $submittedTotal = [long]0
  $members = @()
  foreach ($id in @($ids.Keys)) {
    $name = $null
    if ($state.records.Member) { $name = $state.records.Member[$id].record.displayName }
    $minutes = [long]0
    $count = 0
    if ($live.ContainsKey($id)) { $minutes = $live[$id].minutes; $count = $live[$id].count }
    $record = $latest[$id]
    $submittedMinutes = $null
    if ($record) { $submittedMinutes = [long]$record.indirectMinutes; $submittedTotal += $submittedMinutes }
    $total += $minutes
    $members += ,([ordered]@{ memberId=$id; memberName=$name; minutes=$minutes; entryCount=$count;
      latestVersion=$(if ($record) { [int]$record.version } else { 0 });
      submittedMinutes=$submittedMinutes; submittedAt=$record.submittedAt;
      changed=$(if ($record) { $minutes -ne $submittedMinutes } else { $minutes -gt 0 }) })
  }
  return @{ totalMinutes=$total; submittedTotalMinutes=$submittedTotal;
    members=@($members | Sort-Object { [string]$_.memberName }, { [string]$_.memberId }) }
}

# The weekly page: every title the member can see, or the one title asked for.
# view=draft returns the week's data of each title, view=submitted its latest submitted version.
function Get-WeeklyLedger($query) {
  $start = Get-WeekStartDate $query.weekStartDate
  $view = [string]$query.view
  if (-not $view) { $view = 'draft' }
  if ($view -cnotin @('draft', 'submitted')) { throw 'BAD_REQUEST:view must be draft or submitted' }
  $state = Get-StoreState
  $actor = [string]$query.memberId
  $visible = Get-VisibleTitleIds $state $actor 'view'
  $editable = Get-VisibleTitleIds $state $actor 'edit'
  $seesMoney = Test-SeesMoney $state $actor
  $groups = Get-WeeklyRecordsByTitle $state
  $only = [string]$query.titleId
  $titleNodes = @()
  if ($state.records.Title) {
    foreach ($entry in $state.records.Title.Values) { $titleNodes += ,@{ record=$entry.record; name=$entry.record.name } }
  }
  $titles = @()
  $submittedWeeks = @()
  $week = $null
  $weekEnd = $null
  foreach ($node in (Get-WeeklySorted $titleNodes)) {
    $title = $node.record
    $titleId = [string]$title.id
    if (-not $visible.Contains($titleId)) { continue }
    if ($only) { if ($titleId -ne $only) { continue } }
    elseif ($title.archivedAt) { continue }
    $scope = New-WeeklyScope $title $editable.Contains($titleId) $start
    $week = $scope.weekStartDate
    $weekEnd = $scope.weekEndDate
    $records = $groups[$titleId]
    if ($null -eq $records) { $records = @{} }
    # The weeks of this title that have a submitted version, for the week list of the page.
    $counts = @{}
    foreach ($entry in $records.WeeklySubmission) {
      $record = $entry.record
      if ($record.memberId -or $record.titleId -ne $titleId -or $record.version -lt 1) { continue }
      $counts[[string]$record.weekStartDate] = 1 + [int]$counts[[string]$record.weekStartDate]
    }
    foreach ($key in $counts.Keys) { $submittedWeeks += ,@{ weekStartDate=$key; titleId=$titleId; versionCount=$counts[$key] } }
    if ($view -eq 'draft') {
      $titles += ,(Complete-WeeklyDraft (New-WeeklyDraft $state $scope $records) $scope $records.WeeklySubmission)
      continue
    }
    $versions = @(Get-WeeklyVersions $records.WeeklySubmission $scope)
    $latest = $null
    foreach ($version in $versions) { if (-not $version.memberId) { $latest = $version; break } }
    # A title that has no version for the week yet is shown as it stands now (Schema v2 constraint
    # weekly-read-view): the same data the editing view gets, marked as not submitted.
    if (-not $latest) {
      $current = Complete-WeeklyDraft (New-WeeklyDraft $state $scope $records) $scope $records.WeeklySubmission
      $current['current'] = $true
      $titles += ,$current
      continue
    }
    # The version is handed out without its amounts to a member who does not read them.
    if ($latest -and -not $seesMoney) { $latest = Hide-WeeklyMoney $latest }
    $titles += ,@{ titleId=$titleId; titleName=$title.name; weekStartDate=$scope.weekStartDate; weekEndDate=$scope.weekEndDate;
      canEdit=$scope.canEdit; versions=@(Get-WeeklyVersionList $versions); submission=$latest }
  }
  if (-not $week) {
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $week = $start.ToString('yyyy-MM-dd', $culture)
    $weekEnd = $start.AddDays(6).ToString('yyyy-MM-dd', $culture)
  }
  $indirect = @{ totalMinutes=0; submittedTotalMinutes=0; members=@() }
  if ($actor -and $state.records.Member -and $state.records.Member[$actor]) { $indirect = Get-WeeklyIndirect $state $start $week }
  return @{ weekStartDate=$week; weekEndDate=$weekEnd; view=$view; titles=$titles; indirect=$indirect;
    submittedWeeks=$submittedWeeks }
}

function Get-WeeklySubmission($query) {
  if (-not $query.submissionId) { throw 'BAD_REQUEST:submissionId is required' }
  $state = Get-StoreState
  $scope = Get-WeeklyScope $query $state
  if (-not $scope) { return $null }
  $entries = (Get-WeeklyRecordsByTitle $state)[$scope.titleId].WeeklySubmission
  $record = Get-WeeklyVersions $entries $scope | Where-Object { $_.id -eq $query.submissionId } | Select-Object -First 1
  if (-not $record) { return $null }
  if (@($record.sections).Count -eq 1 -and @($record.sections)[0].titleId -eq $scope.titleId) {
    if (-not (Test-SeesMoney $state ([string]$query.memberId))) { return (Hide-WeeklyMoney $record) }
    return $record
  }
  throw 'CONFLICT:Weekly submission has an invalid title section'
}

function Submit-WeeklyReport($payload) {
  $request = ConvertTo-Plain $payload
  if ($request.targetMemberId) { throw 'BAD_REQUEST:Reload the team draft before submitting' }
  if (($request.baseVersion -isnot [int] -and $request.baseVersion -isnot [long]) -or
      $request.baseVersion -lt 0 -or $request.baseVersion -ge [int]::MaxValue -or
      $request.draftToken -isnot [string] -or $request.draftToken -notmatch '^[0-9A-F]{64}$') {
    throw 'BAD_REQUEST:baseVersion and draftToken are required'
  }
  # A submitted version is a fixed snapshot, so it waits until conflicting edits are settled.
  $submitState = Get-StoreState
  if ($submitState.conflicts.Count) { throw 'CONFLICT:Workspace contains unresolved record conflicts' }
  $scope = Get-WeeklyScope $request $submitState
  if (-not $scope -or -not $scope.canEdit) { throw 'BAD_REQUEST:Selected member cannot submit this title' }
  $parsedId = [guid]::Empty
  if (-not [guid]::TryParseExact($scope.titleId, 'D', [ref]$parsedId)) { throw 'BAD_REQUEST:Invalid title ID' }
  $directory = Join-Path (Get-TitleRecordsPath ([string]$scope.titleId)) 'operations'
  $lockPath = Join-Path $directory '.weekly-submissions.lock'
  try {
    $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  } catch [IO.IOException] {
    if (($_.Exception.HResult -band 0xffff) -in @(32, 33)) { throw 'CONFLICT:A weekly report is being submitted for this title' }
    throw
  }
  try {
    $state = Get-StoreState
    $scope = Get-WeeklyScope $request $state
    if (-not $scope -or -not $scope.canEdit) { throw 'BAD_REQUEST:Selected member cannot submit this title' }
    $records = (Get-WeeklyRecordsByTitle $state)[$scope.titleId]
    if ($null -eq $records) { $records = @{} }
    $versions = @(Get-WeeklyVersions $records.WeeklySubmission $scope | Where-Object { -not $_.memberId })
    $latest = if ($versions.Count) { [int]$versions[0].version } else { 0 }
    if ($latest -ne $request.baseVersion) { throw 'CONFLICT:The latest version changed. Reload the weekly draft.' }
    $draft = New-WeeklyDraft $state $scope $records
    $contentToken = Get-WeeklyDraftToken $draft
    # The ledger was read from the overview's data when this token was issued; any change since then is refused.
    if ($contentToken -ne $request.draftToken) {
      throw 'CONFLICT:The weekly draft changed. Reload it before submitting.'
    }
    # Schema v2 constraint weekly-submission-scope: a new version needs something new.
    if ($versions.Count -and @($versions[0].sections)[0].contentToken -eq $contentToken) {
      throw 'BAD_REQUEST:The weekly report is unchanged since the latest version'
    }
    $actor = $state.records.Member[[string]$request.memberId].record
    if (-not $actor) { throw 'BAD_REQUEST:An existing memberId is required' }
    $section = New-WeeklySnapshotSection $draft
    $section['ledger'] = ConvertTo-WeeklyLedger $request.ledger $state $scope.titleId (Test-SeesMoney $state ([string]$request.memberId))
    $section['contentToken'] = $contentToken
    $section['submittedByName'] = $actor.displayName
    $id = [guid]::NewGuid().ToString()
    $record = @{ id=$id; titleId=$scope.titleId; memberId=$null; weekStartDate=$scope.weekStartDate;
      version=($latest + 1); submittedAt=[DateTime]::UtcNow.ToString('o'); submittedByMemberId=$actor.id; sections=@($section) }
    Add-Operation $directory 'WeeklySubmission' $id $record '' $actor.id -PublishAtomically | Out-Null
    return $record
  } finally { $lock.Dispose() }
}

# Schema v2 constraint weekly-indirect-owner: a member submits the weekly total of their own indirect work.
function Submit-WeeklyIndirect($payload) {
  $request = ConvertTo-Plain $payload
  $start = Get-WeekStartDate $request.weekStartDate
  $week = $start.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
  foreach ($key in @('baseVersion', 'indirectMinutes')) {
    $value = $request[$key]
    if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0 -or $value -ge [int]::MaxValue) {
      throw 'BAD_REQUEST:baseVersion and indirectMinutes are required'
    }
  }
  $submitState = Get-StoreState
  if ($submitState.conflicts.Count) { throw 'CONFLICT:Workspace contains unresolved record conflicts' }
  $directory = Join-Path $script:StoreRoot 'shared/operations'
  $lockPath = Join-Path $directory '.weekly-indirect.lock'
  try {
    $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  } catch [IO.IOException] {
    if (($_.Exception.HResult -band 0xffff) -in @(32, 33)) { throw 'CONFLICT:Indirect work is being submitted' }
    throw
  }
  try {
    $state = Get-StoreState
    $actorId = [string]$request.memberId
    if (-not $actorId -or -not $state.records.Member -or -not $state.records.Member[$actorId]) {
      throw 'BAD_REQUEST:An existing memberId is required'
    }
    $actor = $state.records.Member[$actorId].record
    $live = (Get-WeeklyIndirectMinutes $state $start)[[string]$actor.id]
    $minutes = if ($live) { [long]$live.minutes } else { [long]0 }
    $previous = (Get-WeeklyIndirectLatest $state $week)[[string]$actor.id]
    $latest = if ($previous) { [int]$previous.version } else { 0 }
    if ($latest -ne $request.baseVersion) { throw 'CONFLICT:The latest version changed. Reload the weekly draft.' }
    if ($minutes -ne $request.indirectMinutes) { throw 'CONFLICT:The weekly draft changed. Reload it before submitting.' }
    if ($previous) {
      if ([long]$previous.indirectMinutes -eq $minutes) { throw 'BAD_REQUEST:Indirect work is unchanged since the latest version' }
    } elseif ($minutes -eq 0) { throw 'BAD_REQUEST:There is no indirect work to submit for this week' }
    $id = [guid]::NewGuid().ToString()
    $record = @{ id=$id; weekStartDate=$week; memberId=$actor.id; version=($latest + 1);
      submittedAt=[DateTime]::UtcNow.ToString('o'); submittedByMemberId=$actor.id; indirectMinutes=$minutes }
    Add-Operation $directory 'WeeklyIndirectSubmission' $id $record '' $actor.id -PublishAtomically | Out-Null
    return $record
  } finally { $lock.Dispose() }
}
