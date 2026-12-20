# Schema v2 constraints summary-report and report-block: a summary report is a scope (an occasion,
# the titles it covers, a period) and a row of blocks that the screen lays out as landscape pages.
# Reports and blocks are saved through the record routes; these checks run inside Save-RecordCore.

$script:ReportKinds = @('title', 'quarter', 'annual', 'meeting')
$script:ReportBlockKinds = @('text', 'metricTable', 'progressChart', 'bugChart', 'costChart', 'gantt', 'cards')
# The kinds of block without columns: the charts, the gantt and the cards. They say how deep their rows go.
$script:ReportChartKinds = @('progressChart', 'bugChart', 'costChart', 'gantt', 'cards')
# What a chart draws of a row and can leave out: the parts of the bar of the BUG chart, the two
# halves of the cost chart. The other blocks draw one thing.
$script:ReportSeries = @{ bugChart=@('bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount'); costChart=@('hours', 'money') }
# A block leaves out up to this many rows.
$script:ReportHiddenRowLimit = 2000
# A table shows the totals up to the date of the report, or what was added within its period.
$script:ReportFigures = @('total', 'period')
# The columns that have a figure for a period; the others (volume, progress, plan, budget) are totals only.
$script:ReportPeriodColumns = @('proposed', 'bug', 'opinionCount', 'actualMinutes', 'actualCost', 'hpSubmitTotal', 'hpFixTotal')
$script:ReportDefaultPeriodColumns = @('proposed', 'actualMinutes', 'actualCost')
# What the figures of a report are worked out from; these are read as of its date (constraint report-as-of).
$script:ReportSnapshotEntities = @('Title', 'Version', 'Task', 'LanguageRow', 'DailyWorkEntry', 'BudgetRevision',
  'TitleRateAssignment', 'RateVersion')
$script:ReportDepths = @('Title', 'Version', 'Task', 'LanguageRow')
$script:ReportColumns = @('volume', 'proposed', 'bug', 'opinionCount', 'progressPercent', 'plannedHours', 'actualMinutes',
  'budget', 'actualCost', 'hpSubmitTotal', 'hpFixTotal', 'hpFixRate')
$script:ReportDefaultColumns = @('volume', 'proposed', 'progressPercent', 'plannedHours', 'actualMinutes')

# Who reads the reports: the titles shown to the member, whether the member is registered and in
# use, and whether confidential things are shown to the member. The titles can be handed in when
# they were worked out already.
function Get-ReportReader($state, [string]$memberId, $titles = $null) {
  $member = if ($memberId -and $state.records.Member) { $state.records.Member[$memberId] } else { $null }
  if ($null -eq $titles) { $titles = Get-VisibleTitleIds $state $memberId 'view' }
  return @{ titles=$titles; inUse=[bool]($member -and $member.record.active -ne $false);
    confidential=(Test-SeesConfidential $state $memberId) }
}

# Whether the member reads the report: a member in use who sees every title it covers (constraint
# cross-title-report-visibility) and, when the report is confidential, sees confidential things
# (constraint report-visibility). A report saved before it had a visibility is public.
function Test-ReportVisible($report, $reader) {
  if (-not $report -or $report.deletedAt -or $report.scopeKind -cnotin $script:ReportKinds) { return $false }
  if (-not $reader -or -not $reader.inUse) { return $false }
  if ($report.visibility -ceq 'confidential' -and -not $reader.confidential) { return $false }
  $titles = @($report.sourceTitleIds)
  # Meeting material covers no title until a block shows one (constraint summary-report). Until
  # then it holds no figures of any title, and every member reads it. A title leaves a report only
  # when no block names it and no version was finalized, so nothing of a title stays behind.
  if ($titles.Count -eq 0) { return ($report.scopeKind -ceq 'meeting') }
  foreach ($titleId in $titles) { if (-not $reader.titles.Contains([string]$titleId)) { return $false } }
  return $true
}

# Before a save looks at what it was sent: the report as it is, or the report of the block as it
# is, is one the member reads. Deleted reports and those of a kind no longer used are answered
# further on, each in its own words.
function Assert-ReportReadable($state, [string]$entity, $current, [string]$memberId) {
  $report = if ($entity -eq 'SummaryReport') { $current } elseif ($state.records.SummaryReport) {
    $state.records.SummaryReport[[string]$current.record.reportId] } else { $null }
  if (-not $report -or $report.record.deletedAt -or $report.record.scopeKind -cnotin $script:ReportKinds) { return }
  if (-not (Test-ReportVisible $report.record (Get-ReportReader $state $memberId))) {
    throw 'BAD_REQUEST:Selected member cannot edit this report'
  }
}

function Assert-SummaryReportRecord($state, $record, $current, [string]$memberId) {
  if ($current -and $current.record.scopeKind -cnotin $script:ReportKinds) {
    throw 'BAD_REQUEST:This kind of report is no longer used'
  }
  if ($current -and $current.record.deletedAt) { throw 'CONFLICT:Report was deleted' }
  if ($record.title -isnot [string] -or [string]::IsNullOrWhiteSpace($record.title) -or $record.title.Trim().Length -gt 160) {
    throw 'BAD_REQUEST:A report title of 1 to 160 characters is required'
  }
  $record.title = $record.title.Trim()
  # A member who does not read amounts makes and changes meeting material only (constraint member-money).
  if (-not (Test-ReportKindOpen $state $memberId $record) -or ($current -and -not (Test-ReportKindOpen $state $memberId $current.record))) {
    throw 'BAD_REQUEST:This kind of report is open to administrators only'
  }
  # Public or confidential, as a title is (constraint report-visibility). A report saved before the
  # field existed is public. Who does not see confidential things would lose the report by making it
  # confidential, and never changes one that is.
  if ($record.visibility -cnotin @('public', 'confidential')) { $record.visibility = 'public' }
  $wasConfidential = [bool]($current -and $current.record.visibility -ceq 'confidential')
  if (($wasConfidential -or $record.visibility -ceq 'confidential') -and -not (Test-SeesConfidential $state $memberId)) {
    if ($wasConfidential) { throw 'BAD_REQUEST:Selected member cannot edit this report' }
    throw 'BAD_REQUEST:Only a member who sees confidential titles makes a report confidential'
  }
  # The titles the report covers: known, without repeats, and all shown to the member.
  $visible = Get-VisibleTitleIds $state $memberId 'view'
  $titles = New-Object 'System.Collections.Generic.List[string]'
  foreach ($titleId in @($record.sourceTitleIds)) {
    $entry = if ($titleId -is [string] -and $state.records.Title) { $state.records.Title[$titleId] } else { $null }
    if (-not $entry -or -not $visible.Contains([string]$entry.record.id) -or $titles.Contains([string]$entry.record.id)) {
      throw 'BAD_REQUEST:Select titles the member can see, each one once'
    }
    $titles.Add([string]$entry.record.id)
  }
  # Meeting material may start without titles: its blocks choose them. Every other report covers a title.
  if ($titles.Count -eq 0 -and $record.scopeKind -cne 'meeting') { throw 'BAD_REQUEST:Select titles the member can see, each one once' }
  $record.sourceTitleIds = $titles.ToArray()
  if ($record.scopeKind -eq 'title') {
    $own = if ($record.scopeTitleId -is [string] -and $state.records.Title) { $state.records.Title[$record.scopeTitleId] } else { $null }
    # The report of a title covers that title; other titles may stand beside it, to compare (2026-12-20).
    if (-not $own -or -not $titles.Contains([string]$own.record.id)) {
      throw 'BAD_REQUEST:A title report covers its own title'
    }
    $record.scopeTitleId = $own.record.id
  } elseif ($record.scopeTitleId) {
    throw 'BAD_REQUEST:Only a title report names one title as its scope'
  }
  if ($current) {
    $before = $current.record
    # The titles of a report can change (2026-12-20); who changes it sees every title it covered until now,
    # so nobody opens a report by taking out the title that kept it from them.
    foreach ($titleId in @($before.sourceTitleIds)) {
      if (-not $visible.Contains([string]$titleId)) { throw 'BAD_REQUEST:Selected member cannot edit this report' }
    }
    if ($record.scopeKind -ne $before.scopeKind -or [string]$record.scopeTitleId -ne [string]$before.scopeTitleId) {
      throw 'BAD_REQUEST:The occasion of a report cannot be changed'
    }
    $removed = @($before.sourceTitleIds | Where-Object { -not $titles.Contains([string]$_) })
    if ($removed.Count) {
      # A finalized version holds the figures of the titles the report covered when it was made, and it is
      # read by whoever sees the titles the report covers now: a title is not taken out of such a report.
      if ($state.records.SummaryReportVersion) {
        foreach ($entry in $state.records.SummaryReportVersion.Values) {
          if ([string]$entry.record.reportId -eq [string]$record.id) {
            throw 'BAD_REQUEST:A report with finalized versions keeps its titles'
          }
        }
      }
      # A block shows titles the report covers (settings.titleIds): the block lets go of a title first.
      if ($state.records.ReportBlock) {
        foreach ($entry in $state.records.ReportBlock.Values) {
          if ([string]$entry.record.reportId -ne [string]$record.id -or $entry.record.deletedAt) { continue }
          if ($entry.record.settings -isnot [System.Collections.IDictionary] -or $null -eq $entry.record.settings.titleIds) { continue }
          foreach ($titleId in @($entry.record.settings.titleIds)) {
            if ($removed -contains [string]$titleId) { throw 'BAD_REQUEST:A block of the report still shows a title that is taken out' }
          }
        }
      }
    }
  }
  # The period: both ends or none; a fiscal quarter or year (the fiscal year starts in April) for those occasions.
  $start = if ($record.periodStart) { ConvertTo-CalendarDate $record.periodStart } else { $null }
  $end = if ($record.periodEnd) { ConvertTo-CalendarDate $record.periodEnd } else { $null }
  if (($record.periodStart -and -not $start) -or ($record.periodEnd -and -not $end) -or ([bool]$start -ne [bool]$end)) {
    throw 'BAD_REQUEST:Give both ends of the period, or neither'
  }
  if ($start -and $start -gt $end) { throw 'BAD_REQUEST:The period must start on or before its end' }
  if ($record.scopeKind -in @('quarter', 'annual')) {
    if (-not $start) { throw 'BAD_REQUEST:The period of the report is required' }
    $months = if ($record.scopeKind -eq 'quarter') { 3 } else { 12 }
    $firstMonths = if ($record.scopeKind -eq 'quarter') { @(4, 7, 10, 1) } else { @(4) }
    if ($start.Day -ne 1 -or $start.Month -notin $firstMonths -or $end -ne $start.AddMonths($months).AddDays(-1)) {
      throw 'BAD_REQUEST:The period does not match a fiscal quarter or year'
    }
  }
  if (-not $start) { $record.periodStart = $null; $record.periodEnd = $null }
  # The day whose end the figures are taken at; empty means the figures of the moment (constraint report-as-of).
  if ($record.asOfDate -and -not (ConvertTo-CalendarDate $record.asOfDate)) {
    throw 'BAD_REQUEST:asOfDate must be a valid date (yyyy-MM-dd)'
  }
  if (-not $record.asOfDate) { $record.asOfDate = $null }
  # A report that was finalized stays: its versions are the record of what was handed over (constraint report-version).
  if ($record.deletedAt -and $state.records.SummaryReportVersion) {
    foreach ($entry in $state.records.SummaryReportVersion.Values) {
      if ([string]$entry.record.reportId -eq [string]$record.id) {
        throw 'BAD_REQUEST:A report with finalized versions cannot be deleted'
      }
    }
  }
}

# Schema v2 constraint report-version: finalizing a report keeps its pages as they are at that
# moment. A version is only ever made, and the server numbers it.
function Assert-SummaryReportVersionRecord($state, $record, [string]$memberId) {
  $report = if ($record.reportId -is [string] -and $state.records.SummaryReport) { $state.records.SummaryReport[$record.reportId] } else { $null }
  if (-not $report -or $report.record.deletedAt -or $report.record.scopeKind -cnotin $script:ReportKinds) {
    throw 'BAD_REQUEST:An existing reportId is required'
  }
  if (-not (Test-ReportVisible $report.record (Get-ReportReader $state $memberId)) -or
      -not (Test-ReportKindOpen $state $memberId $report.record)) {
    throw 'BAD_REQUEST:Selected member cannot edit this report'
  }
  $record.reportId = $report.record.id
  if (-not (ConvertTo-CalendarDate $record.asOfDate)) { throw 'BAD_REQUEST:asOfDate must be a valid date (yyyy-MM-dd)' }
  $pages = if ($null -eq $record.pages) { @() } else { @($record.pages) }
  if ($pages.Count -lt 1 -or $pages.Count -gt 500) { throw 'BAD_REQUEST:pages holds 1 to 500 pages' }
  foreach ($page in $pages) {
    if ($page -isnot [System.Collections.IDictionary] -or -not $page.type) { throw 'BAD_REQUEST:pages holds 1 to 500 pages' }
  }
  # A version made by a member who does not read amounts holds none (constraint member-money).
  if (-not (Test-SeesMoney $state $memberId)) { $record.pages = (Hide-ReportPagesMoney @{ pages=$pages }).pages }
  $latest = $null
  if ($state.records.SummaryReportVersion) {
    foreach ($entry in $state.records.SummaryReportVersion.Values) {
      if ([string]$entry.record.reportId -ne [string]$record.reportId) { continue }
      if ($null -eq $latest -or [int]$entry.record.versionNo -gt [int]$latest.record.versionNo) { $latest = $entry }
    }
  }
  # The same pages as the last version are not a new version.
  if ($latest -and (Test-SameValue $latest.record.pages $record.pages)) {
    throw 'BAD_REQUEST:The report is unchanged since the latest version'
  }
  $record.versionNo = if ($latest) { [int]$latest.record.versionNo + 1 } else { 1 }
}

# placed: the block has a place already, or the save names one.
function Assert-ReportBlockRecord($state, $record, $current, [string]$memberId, [bool]$placed) {
  if ($current -and $current.record.deletedAt) { throw 'CONFLICT:Block was deleted' }
  $report = if ($record.reportId -is [string] -and $state.records.SummaryReport) { $state.records.SummaryReport[$record.reportId] } else { $null }
  if (-not $report -or $report.record.deletedAt -or $report.record.scopeKind -cnotin $script:ReportKinds) {
    throw 'BAD_REQUEST:An existing reportId is required'
  }
  if (-not (Test-ReportVisible $report.record (Get-ReportReader $state $memberId)) -or
      -not (Test-ReportKindOpen $state $memberId $report.record)) {
    throw 'BAD_REQUEST:Selected member cannot edit this report'
  }
  $record.reportId = $report.record.id
  if ($current -and ($record.reportId -ne $current.record.reportId -or $record.kind -ne $current.record.kind)) {
    throw 'BAD_REQUEST:The report and the kind of a block cannot be changed'
  }
  # A new block without a place goes to the end.
  if (-not $placed) {
    $last = 0
    if ($state.records.ReportBlock) {
      foreach ($entry in $state.records.ReportBlock.Values) {
        if ($entry.record.reportId -eq $record.reportId -and -not $entry.record.deletedAt -and
            [double]$entry.record.position -gt $last) { $last = [double]$entry.record.position }
      }
    }
    $record.position = $last + 1
  }
  $heading = ([string]$record.heading).Trim()
  if ($heading.Length -gt 120) { throw 'BAD_REQUEST:heading is limited to 120 characters' }
  $record.heading = if ($heading) { $heading } else { $null }
  if ($record.text -is [string] -and $record.text.Length -gt 4000) { throw 'BAD_REQUEST:text is limited to 4000 characters' }
  if (-not $record.text) { $record.text = $null }
  if ($record.kind -eq 'text') { $record.settings = $null; return }
  # A table of figures and a chart: how deep the rows go.
  $settings = if ($record.settings -is [System.Collections.IDictionary]) { $record.settings } else { @{} }
  $depth = if ($settings.depth) { [string]$settings.depth } else { 'Version' }
  if ($depth -cnotin $script:ReportDepths) { throw 'BAD_REQUEST:settings.depth is not a kind of row' }
  # The rows the block leaves out, by their IDs; a row goes with every row below it. A row that
  # is no longer there may stay in the list: it leaves nothing out.
  $hidden = New-Object 'System.Collections.Generic.List[string]'
  $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  $givenRows = if ($null -eq $settings.hiddenRows) { @() } else { @($settings.hiddenRows) }
  if ($givenRows.Count -gt $script:ReportHiddenRowLimit) { throw 'BAD_REQUEST:settings.hiddenRows holds too many rows' }
  foreach ($rowId in $givenRows) {
    if ($rowId -isnot [string] -or $rowId -notmatch '^[0-9A-Za-z-]{1,64}$' -or -not $seen.Add($rowId)) {
      throw 'BAD_REQUEST:settings.hiddenRows holds the IDs of rows, each one once'
    }
    $hidden.Add($rowId)
  }
  # The titles the block shows, among those the report covers. While it names none it shows the
  # report's own: the title of the report of a title, every title of another report. In the
  # report of a title a list that names that title alone is not kept. In another report the list
  # is kept as it is given, also when it names every title of the report: the block then keeps
  # its titles when the report takes in a title for another block. There a list that names no
  # title is kept too: the block shows no title yet (a new block, before its titles are chosen).
  $shown = New-Object 'System.Collections.Generic.List[string]'
  $givenTitles = if ($null -eq $settings.titleIds) { @() } else { @($settings.titleIds) }
  foreach ($titleId in $givenTitles) {
    $covered = @($report.record.sourceTitleIds | Where-Object { $titleId -is [string] -and [string]$_ -eq $titleId })
    if ($covered.Count -ne 1 -or $shown.Contains([string]$covered[0])) {
      throw 'BAD_REQUEST:settings.titleIds holds titles the report covers, each one once'
    }
    $shown.Add([string]$covered[0])
  }
  if ($report.record.scopeKind -eq 'title' -and $shown.Count -eq 1 -and $shown[0] -eq [string]$report.record.scopeTitleId) { $shown.Clear() }
  $namesTitles = if ($report.record.scopeKind -eq 'title') { $shown.Count -gt 0 } else { $null -ne $settings.titleIds }
  if ($record.kind -in $script:ReportChartKinds) {
    $kept = @{ depth=$depth }
    if ($hidden.Count) { $kept.hiddenRows = $hidden.ToArray() }
    if ($namesTitles) { $kept.titleIds = $shown.ToArray() }
    # What the chart draws of a row: the parts that were chosen, in their own order; all of them while none is named.
    if ($script:ReportSeries.ContainsKey([string]$record.kind) -and $null -ne $settings.series) {
      $known = $script:ReportSeries[[string]$record.kind]
      $chosen = @($settings.series)
      foreach ($key in $chosen) {
        if ($key -isnot [string] -or $key -cnotin $known -or @($chosen | Where-Object { $_ -ceq $key }).Count -ne 1) {
          throw 'BAD_REQUEST:settings.series holds an unknown or repeated part'
        }
      }
      if ($chosen.Count -eq 0) { throw 'BAD_REQUEST:settings.series holds at least one part' }
      if ($chosen.Count -lt $known.Count) { $kept.series = @($known | Where-Object { $_ -cin $chosen }) }
    }
    $record.settings = $kept
    return
  }
  # A table of figures: totals or the figures of the period, and which columns it shows.
  $figures = if ($settings.figures) { [string]$settings.figures } else { 'total' }
  if ($figures -cnotin $script:ReportFigures) { throw 'BAD_REQUEST:settings.figures is total or period' }
  $wasPeriod = $current -and $current.record.settings -is [System.Collections.IDictionary] -and
    $current.record.settings.figures -eq 'period'
  if ($figures -eq 'period' -and -not $wasPeriod -and -not $report.record.periodStart) {
    throw 'BAD_REQUEST:A report without a period has no figures for a period'
  }
  $columns = New-Object 'System.Collections.Generic.List[string]'
  # @($null) would be one empty entry, so a table that names no columns is told apart first.
  $given = if ($null -eq $settings.columns) { @() } else { @($settings.columns) }
  foreach ($key in $given) {
    if ($key -isnot [string] -or $key -cnotin $script:ReportColumns -or $columns.Contains($key)) {
      throw 'BAD_REQUEST:settings.columns holds an unknown or repeated column'
    }
    if ($figures -eq 'period' -and $key -cnotin $script:ReportPeriodColumns) {
      throw 'BAD_REQUEST:settings.columns holds a column that has no figure for a period'
    }
    $columns.Add($key)
  }
  if ($columns.Count -eq 0) {
    $usual = if ($figures -eq 'period') { $script:ReportDefaultPeriodColumns } else { $script:ReportDefaultColumns }
    $columns.AddRange([string[]]$usual)
  }
  $record.settings = @{ depth=$depth; columns=$columns.ToArray(); figures=$figures }
  if ($hidden.Count) { $record.settings.hiddenRows = $hidden.ToArray() }
  if ($namesTitles) { $record.settings.titleIds = $shown.ToArray() }
}

# The records the figures are worked out from, as they were saved at a moment: of each record the
# last version saved before it. A row that was deleted by then is left out; one that was made
# later is not there yet. Only records of titles the member sees now are read.
function Get-RecordsAsOf($state, [DateTime]$moment, $entities, $visible) {
  $found = @{}
  foreach ($entity in $entities) { $found[$entity] = New-Object System.Collections.ArrayList }
  # The earlier versions may still be coming in (lib/store.ps1): they are what this is about.
  Complete-StateHistory $state
  foreach ($key in @($state.history.Keys)) {
    $entity = ([string]$key).Split('|')[0]
    if (-not $found.ContainsKey($entity)) { continue }
    $latest = $null
    $latestAt = $null
    foreach ($version in @($state.history[$key])) {
      $at = ConvertTo-ActivityInstant ([string]$version.occurredAt)
      if ($null -eq $at -or $at -ge $moment) { continue }
      if ($null -eq $latest -or $at -gt $latestAt) { $latest = $version; $latestAt = $at }
    }
    if ($null -eq $latest -or $latest.record.deletedAt) { continue }
    $titleId = [string]$latest.titleId
    if ($entity -eq 'Title' -and -not $titleId) { $titleId = [string]$latest.recordId }
    if ($titleId -and -not $visible.Contains($titleId)) { continue }
    # The hours of a report are the hours of the rows; indirect work belongs to no title.
    if ($entity -eq 'DailyWorkEntry' -and $latest.record.kind -ne 'direct') { continue }
    $record = @{}
    foreach ($field in @($latest.record.Keys)) {
      if ($entity -eq 'LanguageRow' -and $field -in $script:StoreRetiredLanguageFields) { continue }
      $record[$field] = $latest.record[$field]
    }
    [void]$found[$entity].Add(@{ record=$record; headEventId=$latest.eventId; titleId=$titleId })
  }
  $result = @{}
  foreach ($entity in $entities) { $result[$entity] = @($found[$entity]) }
  return $result
}

# Schema v2 constraint report-as-of: the saved state at the end of each of the given days.
# The end of a day is taken by the clock of the PC that runs the server.
function Get-ReportSnapshots($query) {
  $query = ConvertTo-Plain $query
  $memberId = [string]$query.memberId
  $state = Get-StoreState
  if (-not $memberId -or -not $state.records.Member -or -not $state.records.Member[$memberId]) {
    throw 'BAD_REQUEST:An existing memberId is required'
  }
  $dates = @(([string]$query.dates).Split(',') | Where-Object { $_ })
  if ($dates.Count -lt 1 -or $dates.Count -gt 4) { throw 'BAD_REQUEST:Give one to four dates' }
  $visible = Get-VisibleTitleIds $state $memberId 'view'
  # A member who does not read amounts gets no rates and no budgets, and the language rows
  # without their old hand-typed budget (constraint member-money).
  $seesMoney = Test-SeesMoney $state $memberId
  $entities = @($script:ReportSnapshotEntities | Where-Object { $seesMoney -or $_ -notin $script:MoneyEntities })
  $snapshots = @()
  foreach ($date in $dates) {
    $day = ConvertTo-CalendarDate $date
    if (-not $day -or $day.Year -ge 9999) { throw 'BAD_REQUEST:dates must be valid dates (yyyy-MM-dd)' }
    $moment = [DateTime]::SpecifyKind($day.Date.AddDays(1), [DateTimeKind]::Local).ToUniversalTime()
    $records = Get-RecordsAsOf $state $moment $entities $visible
    if (-not $seesMoney) {
      foreach ($entry in @($records.LanguageRow)) { $entry.record['budget'] = $null }
      foreach ($entity in $script:MoneyEntities) { $records[$entity] = @() }
    }
    $snapshots += ,@{ date=[string]$date; records=$records }
  }
  return @{ snapshots=$snapshots }
}
