$script:BudgetEntities = @('RateVersion', 'TitleRateAssignment', 'BudgetRevision')
$script:FirstRateDate = '0001-01-01'

function ConvertTo-BudgetNumber($value, [string]$field, [int]$precision) {
  if ($value -isnot [int] -and $value -isnot [long] -and $value -isnot [double] -and $value -isnot [decimal]) {
    throw "BAD_REQUEST:Invalid $field"
  }
  try { $number = [decimal]$value } catch { throw "BAD_REQUEST:Invalid $field" }
  if ($number -lt 0 -or $number -gt 1000000000 -or $number -ne [math]::Round($number, $precision)) {
    throw "BAD_REQUEST:Invalid $field"
  }
  return $number
}

function Set-BudgetRecord([string]$entity, $record, $state, [string]$titleId) {
  if ($entity -eq 'RateVersion') {
    if ($null -eq (ConvertTo-CalendarDate $record.versionDate)) { throw 'BAD_REQUEST:Invalid rate version date' }
    $record.amountPerHour = ConvertTo-BudgetNumber $record.amountPerHour 'amountPerHour' 0
    foreach ($entry in $state.records.RateVersion.Values) {
      if ($entry.record.versionDate -eq $record.versionDate -and $entry.record.amountPerHour -eq $record.amountPerHour) {
        throw 'CONFLICT:Rate version already exists'
      }
    }
    return
  }

  # Records are hashtables: Windows PowerShell 5.1 sorts them by a key only when given a script block.
  $assignments = @($state.records.TitleRateAssignment.Values | Where-Object { $_.titleId -eq $titleId } |
    ForEach-Object record | Sort-Object { $_.effectiveFrom })
  if ($entity -eq 'TitleRateAssignment') {
    if (-not $record.effectiveFrom -and -not $assignments.Count) { $record.effectiveFrom = $script:FirstRateDate }
    if ($null -eq (ConvertTo-CalendarDate $record.effectiveFrom)) { throw 'BAD_REQUEST:Invalid rate effective date' }
    if ($record.rateVersionId -isnot [string] -or -not $record.rateVersionId) {
      throw 'BAD_REQUEST:An existing rateVersionId is required'
    }
    if ($record.effectiveFrom -in $assignments.effectiveFrom) { throw 'CONFLICT:Rate already assigned for this date' }
    $record.titleId = $titleId
    return
  }

  $language = $state.records.LanguageRow[$record.languageRowId]
  if ($language.record.archivedAt) { throw 'BAD_REQUEST:Archived language row cannot receive a budget' }
  if ($record.languageHeadEventId -isnot [string] -or $record.languageHeadEventId -ne $language.headEventId) {
    throw 'CONFLICT:Stale language row for budget'
  }
  $previous = $state.records.BudgetRevision.Values | Where-Object { $_.record.languageRowId -eq $record.languageRowId } |
    ForEach-Object record | Sort-Object { $_.revisionNo } -Descending | Select-Object -First 1
  if (($null -ne $record.previousRevisionId -and $record.previousRevisionId -isnot [string]) -or
      [string]$record.previousRevisionId -ne [string]$previous.id) { throw 'CONFLICT:Stale budget revision' }

  $record.plannedHours = ConvertTo-BudgetNumber $language.record.plannedHours 'plannedHours' 2
  if ($record.plannedHours -le 0) { throw 'BAD_REQUEST:plannedHours must be positive' }
  $legacy = $null -ne $language.record.budget
  $revision = $legacy -or $null -ne $previous
  $start = $language.record.startDate
  $end = $language.record.dueDate
  if ($revision) {
    if ($null -eq (ConvertTo-CalendarDate $start) -or $null -eq (ConvertTo-CalendarDate $end) -or $start -gt $end) {
      throw 'BAD_REQUEST:Budget revision requires valid planned dates'
    }
    if ($record.reason -isnot [string] -or [string]::IsNullOrWhiteSpace($record.reason) -or $record.reason.Trim().Length -gt 500) {
      throw 'BAD_REQUEST:Budget revision requires a reason'
    }
    $record.reason = $record.reason.Trim()
  } else {
    if (-not $start) { $start = [DateTime]::Today.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) }
    if ($null -eq (ConvertTo-CalendarDate $start)) { throw 'BAD_REQUEST:Invalid planned start date' }
    $record.reason = $null
  }
  $initial = $assignments | Where-Object { $_.effectiveFrom -le $start } | Select-Object -Last 1
  if (-not $initial) { throw 'BAD_REQUEST:No title rate for budget start date' }
  $schedule = @($initial)
  if ($revision) {
    $schedule += @($assignments | Where-Object { $_.effectiveFrom -gt $start -and $_.effectiveFrom -le $end })
    if ($schedule.Count -eq 1 -and $previous.segments.Count -eq 1 -and
        $previous.segments[0].assignmentId -eq $initial.id -and $previous.plannedHours -eq $record.plannedHours) {
      throw 'BAD_REQUEST:Budget plan is unchanged'
    }
    if ($record.segments -isnot [array] -or $record.segments.Count -ne $schedule.Count) {
      throw 'CONFLICT:Stale budget rate schedule'
    }
  }

  $segments = @()
  [decimal]$totalHours = 0
  [decimal]$total = 0
  for ($index = 0; $index -lt $schedule.Count; $index++) {
    $assignment = $schedule[$index]
    $rate = $state.records.RateVersion[$assignment.rateVersionId].record
    $amountPerHour = ConvertTo-BudgetNumber $rate.amountPerHour 'amountPerHour' 2
    $hours = $record.plannedHours
    if ($revision) {
      $inputSegment = $record.segments[$index]
      if ($inputSegment.assignmentId -isnot [string] -or $inputSegment.assignmentId -ne $assignment.id) {
        throw 'CONFLICT:Stale budget rate schedule'
      }
      $hours = ConvertTo-BudgetNumber $inputSegment.plannedHours 'plannedHours' 2
    } elseif ($record.segments) {
      if ($record.segments -isnot [array] -or $record.segments.Count -ne 1 -or
          $record.segments[0].assignmentId -isnot [string] -or $record.segments[0].assignmentId -ne $assignment.id) {
        throw 'CONFLICT:Stale budget rate schedule'
      }
    }
    $effectiveFrom = if ($index -eq 0) { $start } else { $assignment.effectiveFrom }
    $segments += ,@{ assignmentId=$assignment.id; rateVersionId=$rate.id;
      effectiveFrom=$effectiveFrom; plannedHours=$hours; amountPerHour=$amountPerHour }
    $totalHours += $hours
    $total += $hours * $amountPerHour
  }
  if ($totalHours -ne $record.plannedHours) { throw 'BAD_REQUEST:Budget segment plannedHours must add up to the language plan' }
  $record.segments = $segments
  $record.amount = $total
  $record.revisionNo = if ($previous) { $previous.revisionNo + 1 } elseif ($legacy) { 2 } else { 1 }
  $record.previousRevisionId = $previous.id
}
