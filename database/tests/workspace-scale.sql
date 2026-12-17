-- Run with sqlcmd -b -I against an isolated local fixture after migrations 131 through 133.
-- 8,000 synthetic people, 7,999 skills, certificates, and domain records, and 123 organization nodes.
-- All fixture data rolls back. Results contain synthetic data only.
IF DB_NAME() NOT LIKE 'SkillMgmt[_]%' OR CONVERT(int,SERVERPROPERTY('EngineEdition'))=5
 THROW 52000,'Use an isolated local Skill Management fixture database.',1;
IF OBJECT_ID(N'dbo.AccessHasValidDirectReports',N'FN') IS NULL
 THROW 52000,'Apply access performance migrations before this benchmark.',1;
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRAN;
DECLARE @account uniqueidentifier=NEWID(), @admin uniqueidentifier=NEWID();
CREATE TABLE #fixture(account_id uniqueidentifier, admin_id uniqueidentifier);
INSERT #fixture VALUES(@account,@admin);
INSERT dbo.Account(account_id,account_code,display_name,entra_tenant_id) VALUES(@account,CONVERT(varchar(36),@account),N'Performance fixture',NEWID());
INSERT dbo.AccessWorkspace(account_id,revision,personal_baseline_enabled) VALUES(@account,1,1);
CREATE TABLE #fixture_people(n int PRIMARY KEY,id uniqueidentifier NOT NULL);
INSERT #fixture_people VALUES(0,@admin);
;WITH nums AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM nums WHERE n<7999)
INSERT #fixture_people SELECT n,NEWID() FROM nums OPTION(MAXRECURSION 0);
INSERT dbo.AccessPerson(account_id,person_id,display_name,employee_code,active)
SELECT @account,id,CONCAT('Fixture ',n),CONCAT('fixture-',n),IIF(n IN(290,291),0,1) FROM #fixture_people;
INSERT dbo.AccessOrgAssignment(account_id,person_id,manager_id)
SELECT @account,p.id,m.id FROM #fixture_people p JOIN #fixture_people m ON m.n=CASE WHEN p.n<=10 THEN 0 ELSE p.n%10+1 END WHERE p.n>0;
UPDATE a SET manager_id=m.id FROM dbo.AccessOrgAssignment a JOIN #fixture_people p ON p.id=a.person_id JOIN #fixture_people m ON m.n=CASE p.n WHEN 295 THEN 296 WHEN 296 THEN 295 WHEN 297 THEN 290 ELSE 0 END WHERE a.account_id=@account AND p.n IN (295,296,297);
INSERT dbo.BusinessResponsibility(account_id,id,person_id,bundle,scope_kind,effect,active,reason)
VALUES(@account,NEWID(),@admin,'SYSTEM_ADMIN','ORGANIZATION','ALLOW',1,N'Fixture');
INSERT dbo.BusinessResponsibility(account_id,id,person_id,bundle,scope_kind,effect,active,reason)
SELECT @account,NEWID(),id,'BUSINESS_OPERATIONS','ORGANIZATION','ALLOW',1,N'Fixture' FROM #fixture_people WHERE n IN (3,11,12);
INSERT dbo.AccessPersonOverride(account_id,person_id,permission_code,scope_kind,effect)
SELECT @account,id,'skill.verify','ORGANIZATION','DENY' FROM #fixture_people WHERE n=3;
INSERT dbo.AccessPersonOverride(account_id,person_id,permission_code,scope_kind,effect)
SELECT @account,id,'profile.view','OWN','DENY' FROM #fixture_people WHERE n=4;
INSERT dbo.AccessTemplateFeature(account_id,template,learning_enabled,requests_enabled)
VALUES(@account,'EMPLOYEE',0,0),(@account,'SYSTEM_ADMIN',1,1),(@account,'BUSINESS_OPERATIONS',1,0);
DECLARE @role uniqueidentifier=NEWID();
INSERT dbo.AccountRole(account_id,role_id,display_name) VALUES(@account,@role,N'Fixture custom role');
INSERT dbo.AccountRolePermission(account_id,role_id,permission_code,scope_kind,effect)
VALUES(@account,@role,'profile.view','OWN','ALLOW'),(@account,@role,'skill.view','ORGANIZATION','ALLOW');
INSERT dbo.AccessPersonRole(account_id,person_id,role_id)
SELECT @account,id,@role FROM #fixture_people WHERE n BETWEEN 15 AND 35;
DELETE dbo.AccessTemplateFeature WHERE account_id=@account AND template='EMPLOYEE';

DECLARE @skill uniqueidentifier=NEWID(),@domain uniqueidentifier=NEWID();
INSERT dbo.SkillCatalogue(account_id,skill_id,display_name,category,description,status,definition_revision)
VALUES(@account,@skill,N'Fixture skill',N'Engineering',N'Fixture skill', 'PUBLISHED',1);
INSERT dbo.SkillDefinitionVersion(account_id,skill_id,definition_revision,framework_id,display_name,category,description,status)
VALUES(@account,@skill,1,'00000000-0000-4000-8000-000000000003',N'Fixture skill',N'Engineering',N'Fixture skill','PUBLISHED');
INSERT dbo.SkillVersionCriterion(account_id,skill_id,definition_revision,framework_id,rank,description)
SELECT @account,@skill,1,framework_id,rank,description FROM dbo.ProficiencyLevel WHERE framework_id='00000000-0000-4000-8000-000000000003';
INSERT dbo.SkillClaimDraft(account_id,claim_id,person_id,skill_id,revision,definition_revision,skill_name,category,claimed_rank,level_name,level_description,experience_months,description,status,reviewer_id,submitted_at,reviewed_at)
SELECT @account,NEWID(),id,@skill,1,1,N'Fixture skill',N'Engineering',2,N'Intermediate',N'Fixture',24,N'Fixture experience','APPROVED',@admin,SYSUTCDATETIME(),SYSUTCDATETIME() FROM #fixture_people WHERE n>0;
INSERT dbo.CertificationRecord(account_id,id,person_id,reviewer_id,revision,certification_name,provider,category,issue_date,expiry_date,credential_id,credential_url,notes,status,submitted_at,reviewed_at)
SELECT @account,NEWID(),id,@admin,1,N'Fixture credential',N'Fixture issuer',N'Engineering',CONVERT(date,SYSUTCDATETIME()),DATEADD(day,90,CONVERT(date,SYSUTCDATETIME())),N'',N'',N'Fixture','DRAFT',SYSUTCDATETIME(),SYSUTCDATETIME() FROM #fixture_people WHERE n>0;
INSERT dbo.CapabilitySubmission(account_id,id,person_id,reviewer_id,revision,status)
SELECT @account,NEWID(),id,@admin,1,'REVIEWED' FROM #fixture_people WHERE n>0;
INSERT dbo.SkillCertificationLink(account_id,claim_id,certification_id,submission_id,published)
SELECT @account,s.claim_id,c.id,b.id,1 FROM dbo.SkillClaimDraft s
JOIN dbo.CertificationRecord c ON c.account_id=s.account_id AND c.person_id=s.person_id
JOIN dbo.CapabilitySubmission b ON b.account_id=s.account_id AND b.person_id=s.person_id
WHERE s.account_id=@account;
UPDATE dbo.CertificationRecord SET status='APPROVED' WHERE account_id=@account;
INSERT dbo.DomainExperienceTerm(account_id,id,kind,name) VALUES(@account,@domain,'DOMAIN',N'Fixture domain');
INSERT dbo.DomainExperience(account_id,id,person_id,domain_id,start_on,rank,summary,reviewer_id,status,revision,updated_at,approved)
SELECT @account,NEWID(),id,@domain,'2024-01-01',2,N'Fixture experience',@admin,'APPROVED',1,SYSUTCDATETIME(),(SELECT @domain AS domainId,'2024-01-01' AS startOn,2 AS rank,N'Fixture experience' AS summary FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) FROM #fixture_people WHERE n>0;
DECLARE @unit uniqueidentifier=NEWID();
INSERT dbo.AccessOrgNode(account_id,node_id,kind,display_name,parent_id,active) VALUES(@account,@unit,'DELIVERY_UNIT',N'Fixture delivery unit',NULL,1);
CREATE TABLE #fixture_nodes(n int PRIMARY KEY,id uniqueidentifier NOT NULL);
INSERT #fixture_nodes SELECT n,NEWID() FROM #fixture_people WHERE n BETWEEN 1 AND 122;
INSERT dbo.AccessOrgNode(account_id,node_id,kind,display_name,parent_id,active)
SELECT @account,id,'PORTFOLIO',CONCAT('Fixture portfolio ',n),@unit,1 FROM #fixture_nodes WHERE n<=2;
INSERT dbo.AccessOrgNode(account_id,node_id,kind,display_name,parent_id,active)
SELECT @account,n.id,'DEPARTMENT',CONCAT('Fixture account ',n.n),parent.id,1 FROM #fixture_nodes n JOIN #fixture_nodes parent ON parent.n=n.n%2+1 WHERE n.n BETWEEN 3 AND 22;
INSERT dbo.AccessOrgNode(account_id,node_id,kind,display_name,parent_id,active)
SELECT @account,n.id,'TEAM',CONCAT('Fixture team ',n.n),parent.id,1 FROM #fixture_nodes n JOIN #fixture_nodes parent ON parent.n=n.n%20+3 WHERE n.n BETWEEN 23 AND 122;
UPDATE a SET team_id=t.id FROM dbo.AccessOrgAssignment a JOIN #fixture_people p ON p.id=a.person_id JOIN #fixture_nodes t ON t.n=p.n%100+23 WHERE a.account_id=@account;
GO

DECLARE @account uniqueidentifier,@admin uniqueidentifier,@employee uniqueidentifier;
SELECT @account=account_id,@admin=admin_id FROM #fixture;
SELECT @employee=id FROM #fixture_people WHERE n=50;
CREATE TABLE #benchmark_json(json nvarchar(max));
DECLARE @start datetime2=SYSUTCDATETIME();
EXEC dbo.ReadAccessWorkspace @account,0;
PRINT CONCAT('BENCH workspace final ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadAccessWorkspace @account,0,NULL,@employee;
PRINT CONCAT('BENCH certificate reporting context ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
DECLARE @reviewer uniqueidentifier=(SELECT id FROM #fixture_people WHERE n=1);
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadAccessWorkspace @account,0,NULL,@reviewer,@employee;
PRINT CONCAT('BENCH manager review context ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
DELETE FROM #benchmark_json;
INSERT #benchmark_json EXEC dbo.BusinessAdministration @account,@admin;
PRINT CONCAT('BENCH administration final ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF (SELECT COUNT(*) FROM #benchmark_json b CROSS APPLY OPENJSON(b.json,'$.people'))<>8000 OR NOT EXISTS(SELECT 1 FROM #benchmark_json WHERE TRY_CONVERT(int,JSON_VALUE(json,'$.baselineAffectedPeople'))=7998)
 THROW 52001,'Incorrect administration final result at scale.',1;
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadActorAccessContext @account,@admin;
PRINT CONCAT('BENCH actor context admin ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadActorAccessContext @account,@employee;
PRINT CONCAT('BENCH actor context employee ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadOrganization @account;
PRINT CONCAT('BENCH organization ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadSkillCatalogue @account,@admin;
PRINT CONCAT('BENCH catalogue ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadOwnSkillClaims @account,@employee;
PRINT CONCAT('BENCH own skills ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadClaimSkills @account,@employee;
PRINT CONCAT('BENCH claim catalogue ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadOwnSkillSummary @account,@employee;
PRINT CONCAT('BENCH dashboard own skills ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadDirectReportCapability @account,@admin;
PRINT CONCAT('BENCH team analytics ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadOwnOrganization @account,@employee;
PRINT CONCAT('BENCH profile organization ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadCatalogueCertifications @account,@employee;
PRINT CONCAT('BENCH certificate catalogue ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.BusinessContext @account,@admin;
PRINT CONCAT('BENCH business context ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
DELETE FROM #benchmark_json;
INSERT #benchmark_json EXEC dbo.BusinessDashboard @account,@admin,N'{"dataset":"people","minRank":1,"maxRank":4,"page":1}';
PRINT CONCAT('BENCH analytics ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF NOT EXISTS(SELECT 1 FROM #benchmark_json WHERE TRY_CONVERT(int,JSON_VALUE(json,'$.total'))=7998) OR (SELECT COUNT(*) FROM #benchmark_json b CROSS APPLY OPENJSON(b.json,'$.rows'))<>25
 THROW 52001,'Incorrect analytics result at scale.',1;
SET @start=SYSUTCDATETIME();
DELETE FROM #benchmark_json;
INSERT #benchmark_json EXEC dbo.ReadPeopleAdministration @account,@admin,'DIRECTORY',NULL,'people',N'Fixture';
PRINT CONCAT('BENCH directory ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF NOT EXISTS(SELECT 1 FROM #benchmark_json WHERE TRY_CONVERT(int,JSON_VALUE(json,'$.total'))=8000) OR (SELECT COUNT(*) FROM #benchmark_json b CROSS APPLY OPENJSON(b.json,'$.items'))<>10
 THROW 52001,'Incorrect directory result at scale.',1;
SET @start=SYSUTCDATETIME();
EXEC dbo.CertificationWorkspace @account,@employee,'LIST',N'{}';
PRINT CONCAT('BENCH certificates ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.CapabilitySubmissionWorkspace @account,@employee,'MINE',N'{}';
PRINT CONCAT('BENCH capability submissions ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadCertificationNotifications @account,@admin;
PRINT CONCAT('BENCH certification notifications ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadCapabilitySubmissionNotifications @account,@admin;
PRINT CONCAT('BENCH capability notifications ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.CertificationExpiryNotifications @account,@employee;
PRINT CONCAT('BENCH certificate expiry notifications ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadSkillStalenessNotifications @account,@employee;
PRINT CONCAT('BENCH skill reminder notifications ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.OwnAiConversations @account,@admin,'list';
PRINT CONCAT('BENCH genie conversations ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.AnnouncementWorkspace @account,@admin,'FEED';
PRINT CONCAT('BENCH announcements feed ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.DomainExperienceWorkspace @account,@employee,'OWN',N'{}';
PRINT CONCAT('BENCH domain experience ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
DELETE FROM #benchmark_json;
INSERT #benchmark_json EXEC dbo.BusinessDomainExperience @account,@admin,N'{"page":1,"sort":"experience","minRank":1,"minMonths":0,"withinMonths":0}';
PRINT CONCAT('BENCH domain analytics ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF NOT EXISTS(SELECT 1 FROM #benchmark_json WHERE TRY_CONVERT(int,JSON_VALUE(json,'$.total'))=7997) OR (SELECT COUNT(*) FROM #benchmark_json b CROSS APPLY OPENJSON(b.json,'$.rows'))<>25
 THROW 52001,'Incorrect domain analytics result at scale.',1;
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadAssignedSkillReviews @account,@admin;
PRINT CONCAT('BENCH assigned reviews ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadSkillReviewWorkbench @account,@admin,1,N'',N'','ALL';
PRINT CONCAT('BENCH review workbench ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadOwnLearningPlans @account,@admin;
PRINT CONCAT('BENCH learning plans ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadOwnGrowthClaims @account,@admin;
PRINT CONCAT('BENCH growth claims ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadWorkflowList @account,@admin;
PRINT CONCAT('BENCH workflow list ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
DECLARE @matchingSkill uniqueidentifier=(SELECT TOP(1) skill_id FROM dbo.SkillCatalogue WHERE account_id=@account);
DECLARE @matchingPayload nvarchar(max)=(SELECT 1 AS page,JSON_QUERY((SELECT @matchingSkill AS id,1 AS minRank FOR JSON PATH)) AS skills,JSON_QUERY(N'[]') AS certifications FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
SET @start=SYSUTCDATETIME();
DELETE FROM #benchmark_json;
INSERT #benchmark_json EXEC dbo.BusinessPeopleSearch @account,@admin,@matchingPayload;
PRINT CONCAT('BENCH genie people matching ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF NOT EXISTS(SELECT 1 FROM #benchmark_json WHERE TRY_CONVERT(int,JSON_VALUE(json,'$.total'))=7998 AND TRY_CONVERT(int,JSON_VALUE(json,'$.eligibleTotal'))=7997) OR (SELECT COUNT(*) FROM #benchmark_json b CROSS APPLY OPENJSON(b.json,'$.rows'))<>25
 THROW 52001,'Incorrect genie people matching result at scale.',1;
DECLARE @revision int=(SELECT revision FROM dbo.AccessWorkspace WHERE account_id=@account);
SET @start=SYSUTCDATETIME();
EXEC dbo.SaveAccessChange @account,@admin,@revision,'person',@employee,0,N'{"displayName":"Fixture updated","employeeCode":"fixture-50","active":true,"roleIds":[],"overrides":[]}';
PRINT CONCAT('BENCH person save ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF NOT EXISTS(SELECT 1 FROM dbo.AccessAudit WHERE account_id=@account AND target_id=@employee AND revision=@revision+1 AND action='person.updated')
 THROW 52001,'Person save did not record its audit.',1;
SET @revision+=1;
SET @start=SYSUTCDATETIME();
EXEC dbo.SaveBusinessChange @account,@admin,@revision,'PERSONAL_BASELINE',@employee,N'{"enabled":true,"reason":"Fixture benchmark"}';
PRINT CONCAT('BENCH baseline save ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
IF NOT EXISTS(SELECT 1 FROM dbo.AccessAudit WHERE account_id=@account AND revision=@revision+1 AND action='business.personal_baseline')
 THROW 52001,'Baseline save did not record its audit.',1;
-- Also exercise a wider management population and the depth boundary.
UPDATE a SET manager_id=m.id FROM dbo.AccessOrgAssignment a
 JOIN #fixture_people p ON p.id=a.person_id
 JOIN #fixture_people m ON m.n=CASE WHEN p.n<=800 THEN 0 ELSE p.n%800+1 END
 WHERE a.account_id=@account AND p.n NOT IN(295,296,297);
UPDATE a SET manager_id=m.id FROM dbo.AccessOrgAssignment a
 JOIN #fixture_people p ON p.id=a.person_id
 JOIN #fixture_people m ON m.n=CASE WHEN p.n=7500 THEN 0 ELSE p.n-1 END
 WHERE a.account_id=@account AND p.n BETWEEN 7500 AND 7701;
SET @start=SYSUTCDATETIME();
EXEC dbo.ReadAccessWorkspace @account,0;
PRINT CONCAT('BENCH wide workspace ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
DELETE FROM #benchmark_json;
SET @start=SYSUTCDATETIME();
INSERT #benchmark_json EXEC dbo.BusinessAdministration @account,@admin;
PRINT CONCAT('BENCH wide administration ms: ',DATEDIFF(ms,@start,SYSUTCDATETIME()));
SELECT p.n,j.* INTO #checked_managers FROM #benchmark_json b CROSS APPLY OPENJSON(b.json,'$.people')
 WITH(id uniqueidentifier,employeeAccess bit,hasDirectReports bit,managerAccess bit) j
 JOIN #fixture_people p ON p.id=j.id
 WHERE p.n IN(0,1,2,3,4,15,290,295,296,297,799,7698,7699,7700,7701);
IF (SELECT COUNT(*) FROM #checked_managers)<>15 OR EXISTS(
 SELECT 1 FROM #checked_managers WHERE hasDirectReports<>dbo.AccessHasValidDirectReports(@account,id)
 OR managerAccess<>CASE WHEN employeeAccess=1 THEN dbo.AccessCan(@account,id,'skill.verify',0) ELSE 0 END)
 THROW 52001,'Manager results differ from individual access decisions.',1;
DECLARE @cyclic uniqueidentifier=(SELECT id FROM #fixture_people WHERE n=295);
EXEC dbo.ReadAccessWorkspace @account,0,NULL,@cyclic;
-- Ensure the fast path for actors without denies never survives a new deny.
DECLARE @delivery uniqueidentifier=(SELECT TOP(1) node_id FROM dbo.AccessOrgNode
 WHERE account_id=@account AND kind='DELIVERY_UNIT');
IF (SELECT COUNT(*) FROM dbo.BusinessHierarchy(@account,@admin))<>23
 THROW 52001,'Incorrect visible hierarchy.',1;
INSERT dbo.CapabilityLeadScope(account_id,id,person_id,scope_kind,scope_id,effect,active,all_issuers,issuer_ids)
VALUES(@account,NEWID(),@admin,'DELIVERY_UNIT',@delivery,'DENY',1,1,N'[]');
DELETE FROM #benchmark_json;
INSERT #benchmark_json EXEC dbo.BusinessDashboard @account,@admin,N'{"dataset":"certifications","minRank":1,"maxRank":4,"page":1}';
IF NOT EXISTS(SELECT 1 FROM #benchmark_json WHERE JSON_VALUE(json,'$.total')='0' AND JSON_VALUE(json,'$.summary.certified')='0')
 THROW 52001,'A denied issuer appeared in analytics.',1;
ROLLBACK;
PRINT 'BENCH rolled back';
GO
