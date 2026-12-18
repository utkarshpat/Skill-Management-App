-- Run after workspace-peak.ps1 -Seed on a disposable database.
IF DB_NAME() NOT LIKE 'SkillMgmt[_]AnalyticsPerf[_]%' OR CONVERT(int,SERVERPROPERTY('EngineEdition'))=5
 THROW 52000,'Expected isolated local analytics fixture.',1;
SET XACT_ABORT ON;
SET NOCOUNT ON;
BEGIN TRANSACTION;
DECLARE @account uniqueidentifier,@admin uniqueidentifier,@person uniqueidentifier;
SELECT @account=account_id,@admin=admin_id FROM dbo.PeakFixture;
SELECT @person=person_id FROM dbo.AccessPerson WHERE account_id=@account AND employee_code='fixture-50';
CREATE TABLE #result(json nvarchar(max));
INSERT #result EXEC dbo.BusinessAdministration @account,@admin,NULL,2,NULL;
IF NOT EXISTS(SELECT 1 FROM #result WHERE JSON_VALUE(json,'$.directoryTotal')='15000')
 OR (SELECT COUNT(*) FROM #result CROSS APPLY OPENJSON(json,'$.people'))<>50 THROW 52001,'Page mismatch',1;
DELETE #result;
INSERT #result EXEC dbo.BusinessAdministration @account,@admin,NULL,1,N'fixture-14999';
IF NOT EXISTS(SELECT 1 FROM #result WHERE JSON_VALUE(json,'$.directoryTotal')='1' AND JSON_VALUE(json,'$.people[0].employeeCode')='fixture-14999') THROW 52001,'Search mismatch',1;
DECLARE @payload nvarchar(max)=N'{"dataset":"people","minRank":1,"maxRank":4,"page":1}';
DELETE #result;
INSERT #result EXEC dbo.BusinessDashboard @account,@admin,@payload;
DECLARE @summary nvarchar(max)=(SELECT JSON_QUERY(json,'$.summary') FROM #result);
IF @summary IS NULL OR NOT EXISTS(SELECT 1 FROM #result WHERE JSON_VALUE(json,'$.summary.certified')='14997' AND JSON_VALUE(json,'$.summary.skilled')='14997' AND JSON_VALUE(json,'$.total')='14998') THROW 52001,'Full dashboard mismatch',1;
DECLARE @views TABLE(section varchar(24));
INSERT @views VALUES('community'),('records'),('skills'),('certifications');
WHILE EXISTS(SELECT 1 FROM @views)
BEGIN
 DECLARE @section varchar(24)=(SELECT TOP 1 section FROM @views);
 SET @payload=JSON_MODIFY(@payload,'$.section',@section);
 DELETE #result;
 DECLARE @at datetime2=SYSUTCDATETIME();
 INSERT #result EXEC dbo.BusinessDashboard @account,@admin,@payload;
 PRINT CONCAT(@section,' ms ',DATEDIFF(ms,@at,SYSUTCDATETIME()));
 IF NOT EXISTS(SELECT 1 FROM #result WHERE JSON_QUERY(json,'$.summary')=@summary AND JSON_QUERY(json,'$.comparisons') IS NOT NULL AND JSON_QUERY(json,'$.expiry') IS NOT NULL)
 OR (SELECT COUNT(*) FROM #result CROSS APPLY OPENJSON(json,'$.rows'))<>CASE WHEN @section IN('community','records') THEN 25 ELSE 0 END THROW 52001,'Section mismatch',1;
 DELETE @views WHERE section=@section;
END;
IF NOT EXISTS(SELECT 1 FROM dbo.ApprovedSkillTotals WITH(NOEXPAND) WHERE account_id=@account AND person_id=@person AND holders=1) THROW 52001,'Missing aggregate',1;
UPDATE dbo.SkillClaimDraft SET status='REJECTED' WHERE account_id=@account AND person_id=@person;
IF EXISTS(SELECT 1 FROM dbo.ApprovedSkillTotals WITH(NOEXPAND) WHERE account_id=@account AND person_id=@person) THROW 52001,'Stale aggregate',1;
ROLLBACK;
PRINT 'Analytics assertions passed';
