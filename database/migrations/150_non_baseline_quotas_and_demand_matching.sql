-- Preserve Employee fallback for active profile.view holders when baseline is disabled,
-- and optimize formal demand candidate matching with set-based requirement evaluation.
CREATE OR ALTER PROCEDURE dbo.AiTokenBudget
 @account_id uniqueidentifier, @actor_id uniqueidentifier, @reservation_id uniqueidentifier,
 @operation varchar(8), @tokens bigint, @template_limits nvarchar(max),
 @account_limit bigint=NULL
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace access denied.',1;
 IF @operation IS NULL OR @operation NOT IN ('reserve','settle') OR @tokens IS NULL OR @tokens<0
  THROW 51000,'Invalid AI token budget operation.',1;
 DECLARE @day date, @reserved bigint, @locked int, @quota_revision int, @current_revision int,
  @resource nvarchar(255)=N'ai-tokens:'+CONVERT(nvarchar(36),@account_id);
 BEGIN TRY
  IF @operation='reserve'
  BEGIN
   -- Read the policy revision before the roster so changes invalidate this calculation.
   SELECT @quota_revision=revision FROM dbo.AccessWorkspace WHERE account_id=@account_id;
   IF @tokens=0 OR @account_limit<1 OR ISNULL(ISJSON(@template_limits),0)<>1
    THROW 51000,'Invalid AI token limits.',1;
   DECLARE @employee int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.EMPLOYEE')),
    @admin int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.SYSTEM_ADMIN')),
    @analytics int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.BUSINESS_OPERATIONS')),
    @actor_limit int,@workspace_limit bigint,@baseline bit=0;
   IF ISNULL(@employee,0)<1 THROW 51000,'Invalid Employee token limit.',1;

   IF EXISTS(SELECT 1 FROM dbo.AccessWorkspace w CROSS APPLY OPENJSON(COALESCE(w.employee_permissions,dbo.DefaultEmployeePermissions())) p
    WHERE w.account_id=@account_id AND w.personal_baseline_enabled=1 AND p.value='profile.view') SET @baseline=1;
   DECLARE @now datetime2(7)=SYSUTCDATETIME();
   ;WITH ProfileGrants AS (
    SELECT r.person_id,p.effect FROM dbo.AccessPersonRole r JOIN dbo.AccountRolePermission p
     ON p.account_id=r.account_id AND p.role_id=r.role_id
    WHERE r.account_id=@account_id AND p.permission_code='profile.view' AND p.scope_kind IN('OWN','ORGANIZATION')
     AND (p.valid_until IS NULL OR p.valid_until>@now)
    UNION ALL
    SELECT person_id,effect FROM dbo.AccessPersonOverride WHERE account_id=@account_id AND permission_code='profile.view'
     AND scope_kind IN('OWN','ORGANIZATION') AND (valid_until IS NULL OR valid_until>@now)
   ), Grants AS (
    SELECT person_id,MAX(CASE WHEN effect='DENY' THEN 1 ELSE 0 END) AS denied,
     MAX(CASE WHEN effect='ALLOW' THEN 1 ELSE 0 END) AS allowed FROM ProfileGrants GROUP BY person_id
   ), CustomLimits AS (
    SELECT r.person_id,MAX(TRY_CONVERT(int,t.value)) AS token_limit
    FROM OPENJSON(@template_limits) t
    JOIN dbo.AccountRole ar ON ar.account_id=@account_id AND ar.role_id=TRY_CONVERT(uniqueidentifier,t.[key])
    JOIN dbo.AccessPersonRole r ON r.account_id=ar.account_id AND r.role_id=ar.role_id
    WHERE TRY_CONVERT(int,t.value)>0 AND EXISTS(
     SELECT 1 FROM dbo.AccountRolePermission p JOIN dbo.AccessImplementedScope s
      ON s.permission_code=p.permission_code AND s.scope_kind=p.scope_kind
     WHERE p.account_id=r.account_id AND p.role_id=r.role_id AND p.effect='ALLOW'
      AND (p.valid_until IS NULL OR p.valid_until>@now)
      AND dbo.AccessCan(@account_id,r.person_id,p.permission_code,
       CASE WHEN p.scope_kind='OWN' THEN 1 ELSE 0 END)=1
    )
    GROUP BY r.person_id
   )
   SELECT p.person_id,ISNULL(custom.token_limit,0) AS custom_limit
   INTO #eligible FROM dbo.AccessPerson p JOIN dbo.Account a ON a.account_id=p.account_id AND a.status='ACTIVE'
   LEFT JOIN Grants g ON g.person_id=p.person_id
   LEFT JOIN CustomLimits custom ON custom.person_id=p.person_id
   WHERE p.account_id=@account_id AND p.active=1 AND ISNULL(g.denied,0)=0
    AND (@baseline=1 OR g.allowed=1);
   CREATE UNIQUE CLUSTERED INDEX IX_eligible ON #eligible(person_id);
   CREATE TABLE #responsibility_limits(person_id uniqueidentifier NOT NULL,token_limit int NOT NULL);
   IF @admin IS NOT NULL
    INSERT #responsibility_limits SELECT DISTINCT e.person_id,@admin FROM #eligible e JOIN dbo.BusinessResponsibility r
     ON r.account_id=@account_id AND r.person_id=e.person_id AND r.bundle='SYSTEM_ADMIN'
     WHERE r.active=1 AND r.effect='ALLOW' AND (r.valid_until IS NULL OR r.valid_until>@now)
      AND dbo.TemplateFeatureAudience(@account_id,e.person_id,'SYSTEM_ADMIN')=1;
   IF @analytics IS NOT NULL
    INSERT #responsibility_limits SELECT DISTINCT e.person_id,@analytics FROM #eligible e JOIN dbo.BusinessResponsibility r
     ON r.account_id=@account_id AND r.person_id=e.person_id AND r.bundle='BUSINESS_OPERATIONS'
     WHERE r.active=1 AND r.effect='ALLOW' AND (r.valid_until IS NULL OR r.valid_until>@now)
      AND dbo.TemplateFeatureAudience(@account_id,e.person_id,'BUSINESS_OPERATIONS')=1;
   -- Every row in #eligible already holds effective profile.view; fall back to @employee
   -- when no configured custom role or responsibility limit applies, even if @baseline=0.
   SELECT @actor_limit=MAX(CASE WHEN e.person_id=@actor_id THEN limits.token_limit ELSE 0 END),
    @workspace_limit=SUM(CONVERT(bigint,limits.token_limit))
   FROM #eligible e
   LEFT JOIN (SELECT person_id,MAX(token_limit) AS token_limit FROM #responsibility_limits GROUP BY person_id) r ON r.person_id=e.person_id
   CROSS APPLY (SELECT MAX(v.token_limit) AS token_limit FROM
    (VALUES (e.custom_limit),(ISNULL(r.token_limit,0))) v(token_limit)) assigned
   CROSS APPLY (VALUES (COALESCE(NULLIF(assigned.token_limit,0),@employee))) limits(token_limit);
  END;
  BEGIN TRANSACTION;
  EXEC @locked=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
  IF @locked<0 THROW 51029,'AI token budget busy.',1;
  -- A reservation waiting across midnight joins the new UTC day.
  SET @day=CONVERT(date,SYSUTCDATETIME());
  SELECT @reserved=tokens,@day=budget_day FROM dbo.AiTokenReservation
   WHERE account_id=@account_id AND reservation_id=@reservation_id AND actor_id=@actor_id;
  IF @operation='settle'
  BEGIN
   -- Settlement remains possible after revocation and applies to the original UTC day.
   IF @reserved IS NOT NULL
   BEGIN
    UPDATE dbo.AiDailyTokenBudget SET tokens=tokens-@reserved+@tokens
     WHERE account_id=@account_id AND budget_day=@day AND actor_id=@actor_id;
    DELETE FROM dbo.AiTokenReservation
     WHERE account_id=@account_id AND reservation_id=@reservation_id AND actor_id=@actor_id;
   END;
  END
  ELSE IF @reserved IS NULL
  BEGIN
   IF ISNULL(dbo.AccessCan(@account_id,@actor_id,'profile.view',1),0)<>1
    THROW 51003,'Assistant access denied.',1;
   SELECT @current_revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
   IF @quota_revision IS NULL OR @current_revision IS NULL OR @quota_revision<>@current_revision
    THROW 51029,'AI token budget busy.',1;
   IF ISNULL(@actor_limit,0)=0 THROW 51003,'Assistant access denied.',1;
   IF @account_limit<@workspace_limit SET @workspace_limit=@account_limit;
   IF @tokens+ISNULL((SELECT tokens FROM dbo.AiDailyTokenBudget
       WHERE account_id=@account_id AND budget_day=@day AND actor_id=@actor_id),0)>@actor_limit
    OR @tokens+ISNULL((SELECT SUM(tokens) FROM dbo.AiDailyTokenBudget
       WHERE account_id=@account_id AND budget_day=@day),0)>@workspace_limit
    THROW 51029,'AI token budget exhausted.',1;
   UPDATE dbo.AiDailyTokenBudget SET tokens=tokens+@tokens
    WHERE account_id=@account_id AND budget_day=@day AND actor_id=@actor_id;
   IF @@ROWCOUNT=0 INSERT dbo.AiDailyTokenBudget VALUES(@account_id,@day,@actor_id,@tokens);
   INSERT dbo.AiTokenReservation VALUES(@account_id,@reservation_id,@actor_id,@day,@tokens);
   DELETE TOP(100) FROM dbo.AiTokenReservation WHERE account_id=@account_id AND budget_day<DATEADD(day,-7,@day);
   DELETE TOP(100) FROM dbo.AiDailyTokenBudget WHERE account_id=@account_id AND budget_day<DATEADD(day,-7,@day);
  END;
  COMMIT;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH
END;
GO

DECLARE @definition nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessWorkflow',N'P')),CHAR(13),N'');
DECLARE @old nvarchar(max)=REPLACE(N'   SELECT p.person_id,p.display_name,p.employee_code,(SELECT COUNT(*) FROM dbo.BusinessScopedMatchRequirements(@account_id,@actor_id,p.person_id,@requirements) WHERE matched=1) AS matched INTO #candidates FROM dbo.AccessPerson p JOIN dbo.BusinessScopePeople(@account_id,@scopeKind,@scope) membership ON membership.person_id=p.person_id JOIN dbo.BusinessVisiblePeople(@account_id,@actor_id,NULL) visible ON visible.person_id=p.person_id WHERE p.account_id=@account_id;
   DECLARE @required int=(SELECT COUNT(*) FROM OPENJSON(@requirements,''$.skills''))+(SELECT COUNT(*) FROM OPENJSON(@requirements,''$.certifications''));
   SET @result=(SELECT @id AS id,@amendRevision AS revision,SYSUTCDATETIME() AS asOf,@required AS required,(SELECT COUNT(*) FROM #candidates) AS total,@page AS page,25 AS pageSize,JSON_QUERY((SELECT p.person_id AS id,p.display_name AS employee,p.employee_code AS employeeCode,p.matched,CONVERT(bit,CASE WHEN p.matched=@required THEN 1 ELSE 0 END) AS eligible,CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.BusinessShortlist WHERE account_id=@account_id AND demand_id=@id AND person_id=p.person_id) THEN 1 ELSE 0 END) AS shortlisted,JSON_QUERY((SELECT * FROM dbo.BusinessScopedMatchRequirements(@account_id,@actor_id,p.person_id,@requirements) FOR JSON PATH)) AS criteria FROM #candidates p ORDER BY p.matched DESC,p.display_name,p.person_id OFFSET (@page-1)*25 ROWS FETCH NEXT 25 ROWS ONLY FOR JSON PATH)) AS rows FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);',CHAR(13),N'');
IF @definition IS NULL OR CHARINDEX(@old,@definition)=0
 THROW 51000,'Unexpected BusinessWorkflow matching query.',1;
SET @definition=REPLACE(@definition,@old,N'   SELECT p.person_id,p.display_name,p.employee_code INTO #scopedCandidates FROM dbo.AccessPerson p JOIN dbo.BusinessScopePeople(@account_id,@scopeKind,@scope) membership ON membership.person_id=p.person_id JOIN dbo.BusinessVisiblePeople(@account_id,@actor_id,NULL) visible ON visible.person_id=p.person_id WHERE p.account_id=@account_id;
   SELECT CONVERT(int,s.[key]) AS ordinal,CONVERT(varchar(13),''SKILL'') AS type,CONVERT(varchar(36),TRY_CONVERT(uniqueidentifier,JSON_VALUE(s.value,''$.id''))) AS id,c.skill_id,c.display_name COLLATE DATABASE_DEFAULT AS name,TRY_CONVERT(int,JSON_VALUE(s.value,''$.minRank'')) AS min_rank,CONVERT(bit,CASE WHEN c.status=''PUBLISHED'' AND currentVersion.framework_id=''00000000-0000-4000-8000-000000000003'' AND TRY_CONVERT(int,JSON_VALUE(s.value,''$.minRank'')) BETWEEN 1 AND 4 THEN 1 ELSE 0 END) AS matchable,CONVERT(nvarchar(4000),''Four-level framework manager-reviewed proficiency L''+ISNULL(JSON_VALUE(s.value,''$.minRank''),'''')+'' or above'') AS criterion INTO #demandSkills FROM OPENJSON(@requirements,''$.skills'') s JOIN dbo.SkillCatalogue c ON c.account_id=@account_id AND c.skill_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(s.value,''$.id'')) LEFT JOIN dbo.SkillDefinitionVersion currentVersion ON currentVersion.account_id=c.account_id AND currentVersion.skill_id=c.skill_id AND currentVersion.definition_revision=c.definition_revision;
   SELECT CONVERT(int,s.[key]) AS ordinal,CONVERT(varchar(13),''CERTIFICATION'') AS type,CONVERT(varchar(36),c.id) AS id,c.name COLLATE DATABASE_DEFAULT AS name,provider.name AS provider,CONVERT(bit,CASE WHEN c.active=1 AND provider.active=1 THEN 1 ELSE 0 END) AS matchable,CONVERT(nvarchar(4000),''Current manager-reviewed credential; exact master name and provider match (not issuer validation)'') AS criterion INTO #demandCertificates FROM OPENJSON(@requirements,''$.certifications'') s JOIN dbo.CredentialDefinition c ON c.account_id=@account_id AND c.id=TRY_CONVERT(uniqueidentifier,s.value) JOIN dbo.CredentialProvider provider ON provider.account_id=c.account_id AND provider.id=c.provider_id;
   SELECT sc.person_id,ds.ordinal INTO #demandSkillHits FROM #scopedCandidates sc JOIN #demandSkills ds ON ds.matchable=1 WHERE EXISTS(SELECT 1 FROM dbo.SkillClaimDraft d JOIN dbo.SkillDefinitionVersion v ON v.account_id=d.account_id AND v.skill_id=d.skill_id AND v.definition_revision=d.definition_revision WHERE d.account_id=@account_id AND d.person_id=sc.person_id AND d.skill_id=ds.skill_id AND d.status=''APPROVED'' AND v.framework_id=''00000000-0000-4000-8000-000000000003'' AND d.claimed_rank BETWEEN ds.min_rank AND 4);
   CREATE UNIQUE CLUSTERED INDEX IX_DemandSkillHit ON #demandSkillHits(person_id,ordinal);
   DECLARE @demandDate date=CONVERT(date,SYSUTCDATETIME());
   SELECT DISTINCT sc.person_id,dc.ordinal,dc.provider INTO #demandCertHits FROM #demandCertificates dc JOIN dbo.CurrentCertificationRecord r ON r.account_id=@account_id AND r.status=''APPROVED'' AND r.certification_name COLLATE Latin1_General_100_CI_AS=dc.name COLLATE Latin1_General_100_CI_AS AND r.provider COLLATE Latin1_General_100_CI_AS=dc.provider COLLATE Latin1_General_100_CI_AS JOIN #scopedCandidates sc ON sc.person_id=r.person_id WHERE dc.matchable=1 AND r.issue_date<=@demandDate AND (r.expiry_date IS NULL OR r.expiry_date>=@demandDate);
   DELETE FROM #demandCertHits WHERE dbo.BusinessIssuerDenied(@account_id,@actor_id,person_id,provider)=1;
   CREATE UNIQUE CLUSTERED INDEX IX_DemandCertHit ON #demandCertHits(person_id,ordinal);
   SELECT sc.person_id,sc.display_name,sc.employee_code,ISNULL(sh.cnt,0)+ISNULL(ch.cnt,0) AS matched INTO #candidates FROM #scopedCandidates sc LEFT JOIN (SELECT person_id,COUNT(*) AS cnt FROM #demandSkillHits GROUP BY person_id) sh ON sh.person_id=sc.person_id LEFT JOIN (SELECT person_id,COUNT(*) AS cnt FROM #demandCertHits GROUP BY person_id) ch ON ch.person_id=sc.person_id;
   DECLARE @required int=(SELECT COUNT(*) FROM OPENJSON(@requirements,''$.skills''))+(SELECT COUNT(*) FROM OPENJSON(@requirements,''$.certifications''));
   SET @result=(SELECT @id AS id,@amendRevision AS revision,SYSUTCDATETIME() AS asOf,@required AS required,(SELECT COUNT(*) FROM #candidates) AS total,@page AS page,25 AS pageSize,JSON_QUERY((SELECT p.person_id AS id,p.display_name AS employee,p.employee_code AS employeeCode,p.matched,CONVERT(bit,CASE WHEN p.matched=@required THEN 1 ELSE 0 END) AS eligible,CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.BusinessShortlist WHERE account_id=@account_id AND demand_id=@id AND person_id=p.person_id) THEN 1 ELSE 0 END) AS shortlisted,JSON_QUERY((SELECT type,id,name,matched,criterion FROM (SELECT 1 AS group_order,ds.ordinal,ds.type,ds.id,ds.name,CONVERT(bit,CASE WHEN sh.ordinal IS NULL THEN 0 ELSE 1 END) AS matched,ds.criterion FROM #demandSkills ds LEFT JOIN #demandSkillHits sh ON sh.person_id=p.person_id AND sh.ordinal=ds.ordinal UNION ALL SELECT 2 AS group_order,dc.ordinal,dc.type,dc.id,dc.name,CONVERT(bit,CASE WHEN ch.ordinal IS NULL THEN 0 ELSE 1 END) AS matched,dc.criterion FROM #demandCertificates dc LEFT JOIN #demandCertHits ch ON ch.person_id=p.person_id AND ch.ordinal=dc.ordinal) q ORDER BY group_order,ordinal FOR JSON PATH)) AS criteria FROM #candidates p ORDER BY p.matched DESC,p.display_name,p.person_id OFFSET (@page-1)*25 ROWS FETCH NEXT 25 ROWS ONLY FOR JSON PATH)) AS rows FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);');
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO

CREATE OR ALTER PROCEDURE dbo.ReadOwnSkillClaims
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@page int=1
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 THROW 51000,'Invalid page.',1;
 BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @workspace_revision int;
 SELECT @workspace_revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @workspace_revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Own skill access denied.',1;
 SELECT COUNT(*) AS total,CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)=1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)=1 THEN 1 ELSE 0 END) AS canClaim FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND person_id=@actor_id;
 SELECT claim_id AS id,revision,(SELECT TOP(1) i.submission_id FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id WHERE i.account_id=@account_id AND i.kind='SKILL' AND i.record_id=c.claim_id AND i.needs_review=1 AND b.status IN('DRAFT','SUBMITTED') ORDER BY b.updated_at DESC,b.id) AS activeSubmissionId,(SELECT COUNT(*) FROM dbo.SkillCertificationLink l JOIN dbo.CertificationPortfolio cert ON cert.account_id=l.account_id AND cert.id=l.certification_id WHERE l.account_id=@account_id AND l.claim_id=c.claim_id AND cert.supersededById IS NULL) AS linkedCertifications,skill_id AS skillId,skill_name AS skillName,category,definition_revision AS definitionRevision,claimed_rank AS rank,level_name AS levelName,level_description AS levelDescription,experience_months AS experienceMonths,CONVERT(char(10),last_used_on,23) AS lastUsedOn,description,status,updated_at AS updatedAt,projects,evidence,feedback,reviewer_id AS reviewerId
 FROM dbo.SkillClaimDraft c WHERE c.account_id=@account_id AND c.person_id=@actor_id ORDER BY c.updated_at DESC,c.claim_id OFFSET ((@page-1)*25) ROWS FETCH NEXT 25 ROWS ONLY;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;THROW;END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ReadOwnSkillClaims TO [skill_management_runtime];
GO
