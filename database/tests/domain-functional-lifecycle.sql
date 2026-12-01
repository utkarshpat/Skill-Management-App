-- Run on an isolated Skill Management fixture database with migrations through 127.
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME() NOT LIKE 'SkillMgmt[_]%' THROW 52000,'Use a local Skill Management fixture database.',1;

DECLARE @account uniqueidentifier=NEWID(), @admin uniqueidentifier=NEWID(),
 @employee uniqueidentifier=NEWID(), @manager uniqueidentifier=NEWID(),
 @entry uniqueidentifier=NEWID(), @skill uniqueidentifier=NEWID(),
 @claim uniqueidentifier=NEWID(), @amendment uniqueidentifier=NEWID(),
 @domain uniqueidentifier,@industry uniqueidentifier,@request uniqueidentifier,@revision int,
 @payload nvarchar(max), @definition nvarchar(max), @definitionRevision int;
DECLARE @result TABLE(json nvarchar(max));
BEGIN TRANSACTION;
INSERT dbo.Account(account_id,account_code,display_name,entra_tenant_id)
 VALUES(@account,CONVERT(nvarchar(36),@account),'Domain and functional skill lifecycle fixture',NEWID());
INSERT dbo.AccessWorkspace(account_id,revision,personal_baseline_enabled) VALUES(@account,1,1);
INSERT dbo.AccessPerson(account_id,person_id,display_name,employee_code,active) VALUES
 (@account,@admin,'Administrator','A001',1),(@account,@manager,'Manager','M001',1),
 (@account,@employee,'Employee','E001',1);
INSERT dbo.AccessOrgAssignment(account_id,person_id,manager_id) VALUES
 (@account,@admin,NULL),(@account,@manager,@admin),(@account,@employee,@manager);
INSERT dbo.BusinessResponsibility VALUES
 (@account,NEWID(),@admin,'SYSTEM_ADMIN','ORGANIZATION',NULL,'ALLOW',1,NULL,'Fixture Administrator');
INSERT dbo.AccessPersonOverride(account_id,person_id,permission_code,scope_kind,effect,reason)
 VALUES(@account,@manager,'skill.verify','ORGANIZATION','ALLOW','Fixture N+1 reviewer');
INSERT dbo.AccessPersonOverride(account_id,person_id,permission_code,scope_kind,effect,reason)
 SELECT @account,@admin,permission,'ORGANIZATION','ALLOW','Fixture catalogue approver'
 FROM (VALUES('permissions.manage'),('users.manage'),('audit.view'),('skill.catalogue.manage'),('reports.view')) grants(permission);

EXEC dbo.DomainExperienceWorkspace @account,@admin,'CATALOGUE_SAVE',N'{"kind":"DOMAIN","name":"Testing"}';
EXEC dbo.DomainExperienceWorkspace @account,@employee,'REQUEST',N'{"kind":"INDUSTRY","name":"Retail","reason":"Industry experience"}';
SELECT @request=id FROM dbo.DomainExperienceRequest WHERE account_id=@account AND name='Retail';
SET @payload=(SELECT @request AS id,1 AS revision,'APPROVED' AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@admin,'CATALOGUE_DECIDE',@payload;
SELECT @domain=id FROM dbo.DomainExperienceTerm WHERE account_id=@account AND name='Testing';
SELECT @industry=id FROM dbo.DomainExperienceTerm WHERE account_id=@account AND name='Retail';
IF @domain IS NULL OR @industry IS NULL THROW 52001,'Direct add or approval did not create the term.',1;

SET @payload=(SELECT @entry AS intentId,@domain AS domainId,@industry AS industryId,
 '2022-01-01' AS startOn,'2022-12-31' AS endOn,2 AS rank,'Original period' AS summary FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@employee,'SUBMIT',@payload;
EXEC dbo.DomainExperienceWorkspace @account,@employee,'SUBMIT',@payload;
IF (SELECT COUNT(*) FROM dbo.DomainExperience WHERE account_id=@account AND person_id=@employee)<>1
 THROW 52002,'A retry duplicated the original submission.',1;
IF dbo.DomainExperienceCanReview(@account,@manager,@employee,@manager)<>1
 OR dbo.DomainExperienceCanReview(@account,@admin,@employee,@manager)<>0
 OR dbo.DomainExperienceCanReview(@account,@employee,@employee,@manager)<>0
 THROW 52003,'Review must be limited to the assigned current N+1.',1;
SET @payload=(SELECT @entry AS id,1 AS revision,'CHANGES_REQUESTED' AS status,'Add detail' AS feedback FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@manager,'DECIDE',@payload;
IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperience WHERE account_id=@account AND id=@entry AND status='CHANGES_REQUESTED' AND feedback='Add detail')
 THROW 52004,'Review feedback was not saved.',1;
SET @payload=(SELECT @entry AS id,2 AS revision,@domain AS domainId,@industry AS industryId,
 '2022-01-01' AS startOn,'2022-12-31' AS endOn,3 AS rank,'Updated period' AS summary FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@employee,'SUBMIT',@payload;
SET @payload=(SELECT @entry AS id,3 AS revision,'APPROVED' AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@manager,'DECIDE',@payload;
SET @payload=(SELECT @entry AS id,4 AS revision,@domain AS domainId,@industry AS industryId,
 '2022-01-01' AS startOn,'2023-01-31' AS endOn,4 AS rank,'Revision pending' AS summary FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@employee,'SUBMIT',@payload;
SET @payload=(SELECT @entry AS id,5 AS revision,'REJECTED' AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@manager,'DECIDE',@payload;
IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperience WHERE account_id=@account AND id=@entry
 AND status='REJECTED' AND JSON_VALUE(approved,'$.rank')='3' AND JSON_VALUE(approved,'$.endOn')='2022-12-31')
 THROW 52005,'A rejected revision changed the last approved snapshot.',1;

SET @payload=(SELECT @domain AS targetId,'DOMAIN' AS kind,'Software Testing' AS name,'Clarify catalogue term' AS reason FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@employee,'REQUEST',@payload;
SELECT @request=id FROM dbo.DomainExperienceRequest WHERE account_id=@account AND name='Software Testing';
SET @payload=(SELECT @request AS id,1 AS revision,'APPROVED' AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@admin,'CATALOGUE_DECIDE',@payload;
IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperienceTerm WHERE account_id=@account AND id=@domain AND name='Software Testing')
 THROW 52006,'Rename approval did not preserve term identity.',1;
EXEC dbo.DomainExperienceWorkspace @account,@employee,'REQUEST',N'{"kind":"INDUSTRY","name":"Banking","reason":"Secondary proposal"}';
SELECT @request=id FROM dbo.DomainExperienceRequest WHERE account_id=@account AND name='Banking';
SET @payload=(SELECT @request AS id,1 AS revision,'REJECTED' AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.DomainExperienceWorkspace @account,@admin,'CATALOGUE_DECIDE',@payload;
IF EXISTS(SELECT 1 FROM dbo.DomainExperienceTerm WHERE account_id=@account AND name='Banking')
 THROW 52007,'Rejected catalogue term became available.',1;
INSERT @result EXEC dbo.BusinessDomainExperience @account,@admin,
 N'{"domain":"Software Testing","industry":"Retail","minRank":3,"minMonths":12,"page":1,"sort":"experience"}';
IF NOT EXISTS(SELECT 1 FROM @result WHERE JSON_VALUE(json,'$.total')='1'
 AND JSON_VALUE(json,'$.rows[0].months')='12' AND JSON_VALUE(json,'$.rows[0].rank')='3')
 THROW 52008,'Analytics must reflect only matching approved experience.',1;
DELETE FROM @result;
SET @payload=(SELECT @domain AS domainId,@industry AS industryId,CONVERT(bit,1) AS includeTerms,
 1 AS page,'experience' AS sort FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
INSERT @result EXEC dbo.BusinessDomainExperience @account,@admin,@payload;
IF NOT EXISTS(SELECT 1 FROM @result WHERE JSON_VALUE(json,'$.total')='1'
 AND JSON_VALUE(json,'$.domainLabel')='Software Testing' AND JSON_VALUE(json,'$.industryLabel')='Retail'
 AND (SELECT COUNT(*) FROM OPENJSON(json,'$.terms'))=2)
 THROW 52017,'Analytics catalogue options or exact filters did not preserve term identity.',1;
EXEC dbo.DomainExperienceWorkspace @account,@admin,'CATALOGUE_SAVE',N'{"kind":"DOMAIN","name":"Testing"}';
SET @payload=JSON_MODIFY(@payload,'$.domainId',CONVERT(nvarchar(36),(SELECT id FROM dbo.DomainExperienceTerm WHERE account_id=@account AND name='Testing')));
DELETE FROM @result;
INSERT @result EXEC dbo.BusinessDomainExperience @account,@admin,@payload;
IF NOT EXISTS(SELECT 1 FROM @result WHERE JSON_VALUE(json,'$.total')='0')
 THROW 52018,'An exact domain filter returned a partial name match.',1;

SELECT @revision=revision FROM dbo.AccessWorkspace WHERE account_id=@account;
SET @payload=N'{"name":"Oracle Planning","category":"Functional skills","description":"","status":"PUBLISHED","skillType":"FUNCTIONAL","vendor":"Oracle"}';
EXEC dbo.SaveSkillCatalogue @account,@admin,@revision,@skill,1,@payload;
SELECT @revision=revision FROM dbo.AccessWorkspace WHERE account_id=@account;
SET @payload=JSON_MODIFY(@payload,'$.name','Oracle Enterprise Planning');
EXEC dbo.SaveSkillCatalogue @account,@admin,@revision,@skill,0,@payload;
IF NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE account_id=@account AND skill_id=@skill
 AND display_name='Oracle Enterprise Planning' AND skill_type='FUNCTIONAL' AND vendor='Oracle' AND status='PUBLISHED')
 THROW 52009,'Functional skill creation or edit lost classification or vendor.',1;

SELECT @revision=revision FROM dbo.AccessWorkspace WHERE account_id=@account;
SET @definition=JSON_MODIFY(JSON_MODIFY(@payload,'$.active',CONVERT(bit,1)),'$.vendor','Oracle EPM');
SET @payload=(SELECT @amendment AS id,@revision AS revision,@revision AS accessRevision,
 'SKILL' AS type,CONVERT(bit,0) AS isNew,@skill AS targetId,
 'Correct vendor' AS reason,JSON_QUERY(@definition) AS definition FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.BusinessWorkflow @account,@manager,'PROPOSE',@payload;
SELECT @revision=revision FROM dbo.AccessWorkspace WHERE account_id=@account;
SET @payload=(SELECT @amendment AS id,1 AS revision,@revision AS accessRevision,'Verified vendor' AS note FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.BusinessWorkflow @account,@admin,'APPROVE_AMENDMENT',@payload;
SELECT @definitionRevision=definition_revision FROM dbo.SkillCatalogue WHERE account_id=@account AND skill_id=@skill
 AND skill_type='FUNCTIONAL' AND vendor='Oracle EPM' AND status='PUBLISHED';
IF @definitionRevision IS NULL THROW 52012,'Functional amendment approval lost vendor or classification.',1;

SET @payload=(SELECT @skill AS skillId,@definitionRevision AS definitionRevision,
 3 AS rank,12 AS experienceMonths,'2024-02-29' AS lastUsedOn,
 'Built a planning application' AS description,'Planning project' AS projects,
 'Project reference' AS evidence FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC dbo.SaveOwnSkillClaim @account,@employee,@claim,0,@payload;
EXEC dbo.TransitionSkillClaim @account,@employee,@claim,1,'SUBMIT',N'';
EXEC dbo.TransitionSkillClaim @account,@manager,@claim,2,'REQUEST_CHANGES',N'Add project detail';
EXEC dbo.TransitionSkillClaim @account,@employee,@claim,3,'SUBMIT',N'';
EXEC dbo.TransitionSkillClaim @account,@manager,@claim,4,'APPROVE',N'Verified';
IF NOT EXISTS(SELECT 1 FROM dbo.SkillClaimDraft WHERE account_id=@account AND claim_id=@claim AND status='APPROVED')
 THROW 52013,'Functional claim did not complete the N+1 review.',1;
DELETE FROM @result;
INSERT @result EXEC dbo.BusinessDomainExperience @account,@admin,
 N'{"domain":"Software Testing","industry":"Retail","skillType":"FUNCTIONAL","vendor":"Oracle EPM","skill":"Enterprise Planning","page":1,"sort":"experience"}';
IF NOT EXISTS(SELECT 1 FROM @result WHERE JSON_VALUE(json,'$.total')='1')
 THROW 52014,'Domain Analytics did not match the approved functional skill and vendor.',1;
DELETE FROM @result;
INSERT @result EXEC dbo.BusinessDomainExperience @account,@admin,
 N'{"domain":"Software Testing","skillType":"FUNCTIONAL","vendor":"Different vendor","page":1,"sort":"experience"}';
IF NOT EXISTS(SELECT 1 FROM @result WHERE JSON_VALUE(json,'$.total')='0')
 THROW 52015,'A mismatched vendor returned an employee.',1;

SELECT @revision=revision FROM dbo.AccessWorkspace WHERE account_id=@account;
SET @payload=JSON_MODIFY(@definition,'$.status','ARCHIVED');
EXEC dbo.SaveSkillCatalogue @account,@admin,@revision,@skill,0,@payload;
IF NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE account_id=@account AND skill_id=@skill AND status='ARCHIVED')
 THROW 52010,'Catalogue archival failed.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.SkillClaimDraft WHERE account_id=@account AND claim_id=@claim AND status='APPROVED')
 THROW 52016,'Catalogue archival removed historical approval.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.AccessAudit WHERE account_id=@account AND action='domain-catalogue.approved')
 THROW 52011,'Catalogue decision audit missing.',1;
ROLLBACK TRANSACTION;
SELECT 'Domain and functional skill lifecycle checks passed.' AS result;
