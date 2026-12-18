#Requires -Version 7.0
# Run on a disposable SQL Express database with migrations through 134.
# -Seed commits synthetic rows for concurrent connections. Discard the scratch
# database after testing. Each stage is one mixed burst, not a sustained rate.
param(
 [Parameter(Mandatory)][ValidatePattern('^SkillMgmt_AnalyticsPerf_[a-zA-Z0-9_]+$')][string]$Database,
 [switch]$Seed,
 [switch]$AnalyticsSections,
 [ValidateRange(1,10)][int]$PoolSize=8,
 [ValidateRange(1,128)][int[]]$Levels = @(1,4,16,32,64)
)
$ErrorActionPreference='Stop'
$connectionString="Server=.\SQLEXPRESS;Database=$Database;Integrated Security=True;TrustServerCertificate=True;Max Pool Size=$PoolSize;Connect Timeout=30"
if ($Seed) {
 $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'workspace-scale.sql') -Raw
 $parts = $source -split '(?m)^GO\s*$',2
 if ($parts.Count -ne 2 -or !$parts[0].Contains('n<7999') -or !$parts[0].Contains('p.n<=10 THEN 0 ELSE p.n%10+1')) {
   throw 'Check the scale fixture before seeding.'
 }
 $seedSql = $parts[0].Replace('n<7999','n<14999').Replace('p.n<=10 THEN 0 ELSE p.n%10+1','p.n<=1500 THEN 0 ELSE p.n%1500+1')
 $connection = [System.Data.SqlClient.SqlConnection]::new($connectionString)
 try {
   $connection.Open()
   $cmd = $connection.CreateCommand()
   $cmd.CommandTimeout = 120
   $cmd.CommandText = "IF OBJECT_ID('dbo.PeakFixture') IS NOT NULL THROW 52001,'Already seeded.',1;
   $seedSql
   SELECT * INTO dbo.PeakFixture FROM #fixture;
   COMMIT;"
   [void]$cmd.ExecuteNonQuery()
 } finally { $connection.Dispose() }
}
$prefix="
SET NOCOUNT ON;
DECLARE @account uniqueidentifier,@admin uniqueidentifier;
SELECT @account=account_id,@admin=admin_id FROM dbo.PeakFixture;
CREATE TABLE #response(json nvarchar(max));
"
$cases=@(
@{name='analytics'; query='INSERT #response EXEC dbo.BusinessDashboard @account,@admin,N''{"dataset":"people","minRank":1,"maxRank":4,"page":1}'';'; total=14998},
@{name='domain';query='INSERT #response EXEC dbo.BusinessDomainExperience @account,@admin,N''{"page":1,"sort":"experience","minRank":1,"minMonths":0,"withinMonths":0}'';';total=14997},
@{name='matching';query='DECLARE @skill uniqueidentifier=(SELECT TOP(1) skill_id FROM dbo.SkillCatalogue WHERE account_id=@account);
DECLARE @payload nvarchar(max)=(SELECT 1 AS page,JSON_QUERY((SELECT @skill AS id,1 AS minRank FOR JSON PATH)) AS skills,JSON_QUERY(N''[]'') AS certifications FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
INSERT #response EXEC dbo.BusinessPeopleSearch @account,@admin,@payload;';total=14998},
@{name='directory';query='INSERT #response EXEC dbo.ReadPeopleAdministration @account,@admin,''DIRECTORY'',NULL,''people'',N''Fixture'';';total=15000})
if ($AnalyticsSections) {
 foreach ($section in 'community','records','skills','certifications') {
  $payload = @{
   dataset = 'people'
   minRank = 1
   maxRank = 4
   page = 1
   section = $section
  } | ConvertTo-Json -Compress
  $hasRows = $section -in 'community','records'
  $cases += @{
   name = "analytics-$section"
   query = "INSERT #response EXEC dbo.BusinessDashboard @account,@admin,N'$payload';"
   total = if ($hasRows) {14998} else {0}
   rows = if ($hasRows) {25} else {0}
  }
 }
}
foreach($level in $Levels){
 $clock=[Diagnostics.Stopwatch]::StartNew()
 $results=1..([math]::Max($cases.Count,$level)) | ForEach-Object -Parallel {
  $workloads=$using:cases
  $case=$workloads[($_-1)%$workloads.Count]
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $cn=[System.Data.SqlClient.SqlConnection]::new($using:connectionString)
  try {
   $cn.Open()
   $cmd=$cn.CreateCommand()
   $cmd.CommandTimeout=30
   $cmd.CommandText=$using:prefix+" "+$case.query+" SELECT json FROM #response;"
   $body=$cmd.ExecuteScalar()
   $cn.Close()
   $obj=ConvertFrom-Json -InputObject $body
   $rowCount = if ($case.name -eq 'directory') {$obj.items.Count} else {$obj.rows.Count}
   $expectedRows = if ($case.name -eq 'directory') {10} else {$case.rows ?? 25}
   if ($obj.total -ne $case.total -or $rowCount -ne $expectedRows) {
    throw "Unexpected $($case.name) total $($obj.total) or row count $rowCount"
   }
   if ($case.name -like 'analytics*' -and $obj.summary.certified -ne 14997) {
    throw "Unexpected certified employee count $($obj.summary.certified)"
   }
   if ($case.name -eq 'matching' -and $obj.eligibleTotal -ne 14997) {
    throw "Unexpected matching employee count $($obj.eligibleTotal)"
   }
   [pscustomobject]@{name=$case.name;ms=$watch.ElapsedMilliseconds;error=$null}
  } catch {[pscustomobject]@{name=$case.name;ms=$watch.ElapsedMilliseconds;error=$_.Exception.Message}} finally {$cn.Dispose()}
 } -ThrottleLimit $level
 $time=$clock.Elapsed.TotalSeconds
 $times=@($results.ms|Sort-Object)
 $failed=@($results|Where-Object error)
 "burst=$level n=$($times.Count) failed=$($failed.Count) p50=$($times[[math]::Ceiling($times.Count*.5)-1]) p95=$($times[[math]::Ceiling($times.Count*.95)-1]) max=$($times[-1]) rps=$([math]::Round(($times.Count-$failed.Count)/$time,2))"
 foreach ($group in $results | Group-Object name) {
  $successful = @($group.Group | Where-Object { -not $_.error } | Sort-Object ms)
  $p95 = if ($successful.Count) {$successful[[math]::Ceiling($successful.Count*.95)-1].ms} else {'unavailable'}
  "burst=$level workload=$($group.Name) n=$($group.Count) failed=$($group.Count-$successful.Count) p95=$p95"
 }
 if($failed.Count){throw $failed[0].error}
}
