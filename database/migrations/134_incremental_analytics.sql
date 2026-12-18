-- Maintain normalized values on the affected records only. Dates relative to
-- today, authorization, validity and overlapping period unions stay live.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
GO
CREATE VIEW dbo.AnalyticsCredentialIdentity WITH SCHEMABINDING AS
 SELECT account_id,id,CONVERT(nvarchar(200),dbo.CertificationIdentityText(certification_name)) AS analytics_name,
 CONVERT(nvarchar(120),dbo.CertificationIdentityText(provider)) AS analytics_issuer FROM dbo.CertificationRecord;
GO
CREATE UNIQUE CLUSTERED INDEX IX_AnalyticsCredentialIdentity ON dbo.AnalyticsCredentialIdentity(account_id,id);
GO
ALTER TABLE dbo.DomainExperience ADD
 analytics_domain AS TRY_CONVERT(uniqueidentifier,JSON_VALUE(approved,'$.domainId')) PERSISTED,
 analytics_industry AS TRY_CONVERT(uniqueidentifier,JSON_VALUE(approved,'$.industryId')) PERSISTED,
 analytics_rank AS TRY_CONVERT(tinyint,JSON_VALUE(approved,'$.rank')) PERSISTED,
 analytics_start AS TRY_CONVERT(date,JSON_VALUE(approved,'$.startOn'),126) PERSISTED,
 analytics_end AS TRY_CONVERT(date,JSON_VALUE(approved,'$.endOn'),126) PERSISTED;
GO
CREATE INDEX IX_DomainExperience_ApprovedAnalytics ON dbo.DomainExperience(account_id,analytics_domain,person_id,analytics_start,id)
 INCLUDE(analytics_industry,analytics_rank,analytics_end) WHERE approved IS NOT NULL;
CREATE INDEX IX_SkillClaimDraft_ApprovedMatch ON dbo.SkillClaimDraft(account_id,skill_id,person_id,claimed_rank) INCLUDE(definition_revision) WHERE status='APPROVED';
GO
-- Incremental, per-person aggregate. Changes and rollbacks to the underlying
-- claims update the indexed view in the same transaction.
CREATE VIEW dbo.ApprovedSkillTotals WITH SCHEMABINDING AS
 SELECT account_id,person_id,COUNT_BIG(*) AS holders
 FROM dbo.SkillClaimDraft WHERE status='APPROVED' GROUP BY account_id,person_id;
GO
CREATE UNIQUE CLUSTERED INDEX IX_ApprovedSkillTotals ON dbo.ApprovedSkillTotals(account_id,person_id);
GO
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessDomainExperience')),CHAR(13),N''),@old nvarchar(max);
SET @old=N'TRY_CONVERT(date,JSON_VALUE(e.approved,''$.startOn''))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDomainExperience definition.',1;
SET @sql=REPLACE(@sql,@old,N'e.analytics_start');
SET @old=N'TRY_CONVERT(date,JSON_VALUE(e.approved,''$.endOn''))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDomainExperience definition.',1;
SET @sql=REPLACE(@sql,@old,N'e.analytics_end');
SET @old=N'TRY_CONVERT(tinyint,JSON_VALUE(e.approved,''$.rank''))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDomainExperience definition.',1;
SET @sql=REPLACE(@sql,@old,N'e.analytics_rank');
SET @old=N'TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.approved,''$.domainId''))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDomainExperience definition.',1;
SET @sql=REPLACE(@sql,@old,N'e.analytics_domain');
SET @old=N'TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.approved,''$.industryId''))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDomainExperience definition.',1;
SET @sql=REPLACE(@sql,@old,N'e.analytics_industry');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessDashboard')),CHAR(13),N''),@old nvarchar(max);
SET @old=N'CAST(dbo.CertificationIdentityText(c.certification_name) AS nvarchar(200))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'norm.analytics_name');
SET @old=N'CAST(dbo.CertificationIdentityText(c.provider) AS nvarchar(120))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'norm.analytics_issuer');
SET @old=N'INTO #certs FROM dbo.CurrentCertificationRecord c JOIN #people';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'INTO #certs FROM dbo.CurrentCertificationRecord c JOIN dbo.AnalyticsCredentialIdentity norm WITH(NOEXPAND) ON norm.account_id=c.account_id AND norm.id=c.id JOIN #people');
SET @old=N'IF @dataset=''people'' BEGIN';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'DECLARE @section varchar(24)=CASE WHEN @export=0 THEN JSON_VALUE(@payload,''$.section'') END;
 IF @section IN(''skills'',''certifications'') BEGIN SET @rows=N''[]''; SET @total=0; END
 ELSE IF @dataset=''people'' BEGIN');
SET @old=N'(SELECT COUNT(*) FROM #skills s WHERE s.person_id=p.person_id AND s.status=''APPROVED'')';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'CASE WHEN @skill IS NULL AND @rank=1 AND @maxRank=4 AND @skillType='''' AND @vendor=N'''' AND @skillName=N'''' AND @category=''''
 THEN ISNULL((SELECT CONVERT(int,h.holders) FROM dbo.ApprovedSkillTotals h WITH(NOEXPAND) WHERE h.account_id=@account_id AND h.person_id=p.person_id),0)
 ELSE (SELECT COUNT(*) FROM #skills s WHERE s.person_id=p.person_id AND s.status=''APPROVED'') END');
SET @old=N'JSON_QUERY((SELECT TOP(30) g.id';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'JSON_QUERY(CASE WHEN @section IS NULL OR @section IN(''community'') THEN (SELECT TOP(30) g.id');
SET @old=N'FOR JSON PATH)) AS comparisons';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'FOR JSON PATH) ELSE N''[]'' END) AS comparisons');
SET @old=N'JSON_QUERY((SELECT CONVERT(char(7),at,126)';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'JSON_QUERY(CASE WHEN @section IS NULL OR @section IN(''community'',''certifications'') THEN (SELECT CONVERT(char(7),at,126)');
SET @old=N'FOR JSON PATH)) AS activity';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'FOR JSON PATH) ELSE N''[]'' END) AS activity');
SET @old=N'JSON_QUERY((SELECT CASE WHEN expiry_date<@today';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'JSON_QUERY(CASE WHEN @section IS NULL OR @section IN(''community'',''certifications'') THEN (SELECT CASE WHEN expiry_date<@today');
SET @old=N'FOR JSON PATH)) AS expiry';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'FOR JSON PATH) ELSE N''[]'' END) AS expiry');
SET @old=N'JSON_QUERY((SELECT d.id,d.name,d.issuer,d.category';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'JSON_QUERY(CASE WHEN @section IS NULL OR @section IN(''certifications'') THEN (SELECT d.id,d.name,d.issuer,d.category');
SET @old=N'FOR JSON PATH)) AS credentialCoverage';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'FOR JSON PATH) ELSE N''[]'' END) AS credentialCoverage');
SET @old=N'JSON_QUERY((SELECT c.name,c.issuer,COUNT(DISTINCT';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'JSON_QUERY(CASE WHEN @section IS NULL OR @section IN(''certifications'') THEN (SELECT c.name,c.issuer,COUNT(DISTINCT');
SET @old=N'FOR JSON PATH)) AS uncataloguedCredentials';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,N'FOR JSON PATH) ELSE N''[]'' END) AS uncataloguedCredentials');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessPeopleSearch')),CHAR(13),N''),@old nvarchar(max);
SET @old=N'SELECT p.person_id,c.type,c.name,c.criterion,c.matched INTO #criteria FROM #people p
  CROSS APPLY dbo.BusinessScopedMatchRequirements(@account_id,@actor_id,p.person_id,@requirements) c;';
SET @old=REPLACE(@old,CHAR(13),N'');
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessPeopleSearch definition.',1;
SET @sql=REPLACE(@sql,@old,N'SELECT TOP(0) p.person_id,c.type,c.name,c.criterion,c.matched INTO #criteria FROM #people p
  CROSS APPLY dbo.BusinessScopedMatchRequirements(@account_id,@actor_id,p.person_id,@requirements) c;
 -- Parse validated skill criteria once per request. Credential matching still
 -- delegates to the issuer-aware canonical function.
 IF NOT EXISTS(SELECT 1 FROM OPENJSON(@certs))
 BEGIN
  SELECT c.skill_id,c.display_name,TRY_CONVERT(int,JSON_VALUE(s.value,''$.minRank'')) AS min_rank,
   ''Four-level framework manager-reviewed proficiency L''+JSON_VALUE(s.value,''$.minRank'')+'' or above'' AS criterion
  INTO #requiredSkills FROM OPENJSON(@skills) s JOIN dbo.SkillCatalogue c
   ON c.account_id=@account_id AND c.skill_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(s.value,''$.id''))
  JOIN dbo.SkillDefinitionVersion v ON v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision
  WHERE c.status=''PUBLISHED'' AND v.framework_id=''00000000-0000-4000-8000-000000000003'';
  INSERT #criteria SELECT p.person_id,''SKILL'',r.display_name,r.criterion,
   CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.SkillClaimDraft d JOIN dbo.SkillDefinitionVersion v
    ON v.account_id=d.account_id AND v.skill_id=d.skill_id AND v.definition_revision=d.definition_revision
    WHERE d.account_id=@account_id AND d.person_id=p.person_id AND d.skill_id=r.skill_id AND d.status=''APPROVED''
     AND v.framework_id=''00000000-0000-4000-8000-000000000003'' AND d.claimed_rank BETWEEN r.min_rank AND 4)
   THEN 1 ELSE 0 END)
  FROM #people p CROSS JOIN #requiredSkills r;
 END
 ELSE INSERT #criteria SELECT p.person_id,c.type,c.name,c.criterion,c.matched FROM #people p
  CROSS APPLY dbo.BusinessScopedMatchRequirements(@account_id,@actor_id,p.person_id,@requirements) c;
 CREATE CLUSTERED INDEX IX_MatchingPerson ON #criteria(person_id);');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
-- Page only the interactive directory. Preview, save and individual lookups
-- still use the complete server-selected state they require.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessAdministration'));
IF @sql IS NULL OR CHARINDEX(N'@person_id uniqueidentifier=NULL AS BEGIN',@sql)=0
 OR CHARINDEX(N'CREATE TABLE #valid_managers',@sql)=0 OR CHARINDEX(N'(@person_id IS NULL OR p.person_id=@person_id)',@sql)=0
 OR CHARINDEX(N'@revision AS revision,w.personal_baseline_enabled',@sql)=0
 THROW 51000,'Unexpected administration definition.',1;
SET @sql=REPLACE(@sql,N'@person_id uniqueidentifier=NULL AS BEGIN',N'@person_id uniqueidentifier=NULL,
 @directory_page int=NULL,@directory_search nvarchar(150)=NULL AS BEGIN');
SET @sql=REPLACE(@sql,N'CREATE TABLE #valid_managers',N'
 CREATE TABLE #directory(person_id uniqueidentifier PRIMARY KEY);
 DECLARE @directory_total int;
 IF @directory_page IS NOT NULL BEGIN
  IF @directory_page NOT BETWEEN 1 AND 100000 OR @person_id IS NOT NULL THROW 51000,''Invalid directory page.'',1;
  SELECT @directory_total=COUNT(*) FROM dbo.AccessPerson WHERE account_id=@account_id
    AND (@directory_search IS NULL OR CHARINDEX(@directory_search,CONCAT(display_name,N'' '',employee_code))>0);
  INSERT #directory SELECT person_id FROM dbo.AccessPerson WHERE account_id=@account_id
    AND (@directory_search IS NULL OR CHARINDEX(@directory_search,CONCAT(display_name,N'' '',employee_code))>0)
    ORDER BY employee_code,person_id OFFSET (@directory_page-1)*50 ROWS FETCH NEXT 50 ROWS ONLY;
 END;
 CREATE TABLE #valid_managers');
SET @sql=REPLACE(@sql,N'(@person_id IS NULL OR manager_id=@person_id)',N'(@person_id IS NULL OR manager_id=@person_id) AND (@directory_page IS NULL OR manager_id IN (SELECT person_id FROM #directory))');
SET @sql=REPLACE(@sql,N'(@person_id IS NULL OR p.person_id=@person_id)',N'(@person_id IS NULL OR p.person_id=@person_id) AND (@directory_page IS NULL OR p.person_id IN (SELECT person_id FROM #directory))');
SET @sql=REPLACE(@sql,N'(@person_id IS NULL OR person_id=@person_id)',N'(@person_id IS NULL OR person_id=@person_id) AND (@directory_page IS NULL OR person_id IN (SELECT person_id FROM #directory))');
SET @sql=REPLACE(@sql,N'(@person_id IS NULL OR r.person_id=@person_id)',N'(@person_id IS NULL OR r.person_id=@person_id) AND (@directory_page IS NULL OR r.person_id IN (SELECT person_id FROM #directory))');
SET @sql=REPLACE(@sql,N'@revision AS revision,w.personal_baseline_enabled',N'@directory_total AS directoryTotal,@directory_page AS directoryPage,@revision AS revision,w.personal_baseline_enabled');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
