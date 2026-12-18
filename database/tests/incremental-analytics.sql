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
-- A submitted renewal remains visible alongside its source. Once approved,
-- it supersedes the source even if the renewal falls outside the active filter.
DECLARE @today date=CONVERT(date,SYSUTCDATETIME()),@source uniqueidentifier,
 @renewal uniqueidentifier=NEWID(),@submission uniqueidentifier=NEWID();
SELECT @source=id FROM dbo.CertificationRecord WHERE account_id=@account AND person_id=@person;
UPDATE dbo.CertificationRecord SET expiry_date=DATEADD(day,20,@today) WHERE account_id=@account AND id=@source;
INSERT dbo.CertificationRecord(account_id,id,person_id,reviewer_id,revision,certification_name,provider,
 category,issue_date,expiry_date,credential_id,credential_url,notes,status,renewed_from_id)
SELECT @account,@renewal,@person,@admin,1,certification_name,provider,category,
 @today,DATEADD(day,90,@today),N'',N'',N'','DRAFT',@source
FROM dbo.CertificationRecord WHERE account_id=@account AND id=@source;
INSERT dbo.CapabilitySubmission(account_id,id,person_id,reviewer_id,revision,status)
VALUES(@account,@submission,@person,@admin,1,'SUBMITTING');
INSERT dbo.CapabilitySubmissionItem(account_id,submission_id,kind,record_id,needs_review)
VALUES(@account,@submission,'CERTIFICATION',@renewal,1);
INSERT dbo.SkillCertificationLink(account_id,claim_id,certification_id,submission_id,published)
SELECT account_id,claim_id,@renewal,@submission,published
FROM dbo.SkillCertificationLink WHERE account_id=@account AND certification_id=@source;
UPDATE dbo.CertificationRecord SET status='SUBMITTED' WHERE account_id=@account AND id=@renewal;
UPDATE dbo.CapabilitySubmission SET status='SUBMITTED' WHERE account_id=@account AND id=@submission;
SET @payload=N'{"dataset":"certifications","section":"records","validity":"30","minRank":1,"maxRank":4,"page":1}';
DELETE #result;
INSERT #result EXEC dbo.BusinessDashboard @account,@admin,@payload;
IF NOT EXISTS(SELECT 1 FROM #result WHERE JSON_VALUE(json,'$.total')='1'
 AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(json,'$.rows[0].id'))=@source
 AND JSON_VALUE(json,'$.summary.certified')='1' AND JSON_VALUE(json,'$.summary.expiring')='1')
 THROW 52001,'Pending renewal removed its current source.',1;
UPDATE dbo.CapabilitySubmission SET status='REVIEWED' WHERE account_id=@account AND id=@submission;
UPDATE dbo.CertificationRecord SET status='APPROVED' WHERE account_id=@account AND id=@renewal;
DELETE #result;
INSERT #result EXEC dbo.BusinessDashboard @account,@admin,@payload;
IF NOT EXISTS(SELECT 1 FROM #result WHERE JSON_VALUE(json,'$.total')='0'
 AND JSON_VALUE(json,'$.summary.certified')='0' AND JSON_VALUE(json,'$.summary.expiring')='0')
 THROW 52001,'Approved renewal did not supersede its source.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.ApprovedSkillTotals WITH(NOEXPAND) WHERE account_id=@account AND person_id=@person AND holders=1) THROW 52001,'Missing aggregate',1;
UPDATE dbo.SkillClaimDraft SET status='REJECTED' WHERE account_id=@account AND person_id=@person;
IF EXISTS(SELECT 1 FROM dbo.ApprovedSkillTotals WITH(NOEXPAND) WHERE account_id=@account AND person_id=@person) THROW 52001,'Stale aggregate',1;
ROLLBACK;
PRINT 'Analytics assertions passed';
