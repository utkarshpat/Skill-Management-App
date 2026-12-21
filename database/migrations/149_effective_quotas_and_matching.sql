-- Respect effective template access and keep matching work scoped to the current search.
CREATE OR ALTER FUNCTION dbo.TemplateFeatureAudience(
 @account uniqueidentifier, @actor uniqueidentifier, @template varchar(24)
) RETURNS bit AS
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM dbo.AccessPerson p JOIN dbo.Account a ON a.account_id=p.account_id
  WHERE p.account_id=@account AND p.person_id=@actor AND p.active=1 AND a.status='ACTIVE'
 ) RETURN 0;
 IF ISNULL(dbo.AccessCan(@account,@actor,'profile.view',1),0)<>1 RETURN 0;
 IF @template='EMPLOYEE' AND EXISTS(
  SELECT 1 FROM dbo.AccessWorkspace WHERE account_id=@account AND personal_baseline_enabled=1
 ) RETURN 1;
 IF @template='SYSTEM_ADMIN' AND dbo.BusinessSystemAdmin(@account,@actor)=1
  AND dbo.AccessCan(@account,@actor,'permissions.manage',0)=1
  AND dbo.AccessCan(@account,@actor,'users.manage',0)=1
  AND dbo.AccessCan(@account,@actor,'audit.view',0)=1 RETURN 1;
 IF @template='BUSINESS_OPERATIONS' AND dbo.BusinessHasAccess(@account,@actor)=1 AND EXISTS (
  SELECT 1 FROM dbo.BusinessResponsibility r
  WHERE r.account_id=@account AND r.person_id=@actor AND r.bundle='BUSINESS_OPERATIONS'
   AND dbo.BusinessResponsibilityUsable(@account,@actor,r.id)=1
 ) RETURN 1;
 -- An issuer-scoped Business Analytics assignment also belongs to this template.
 IF @template='BUSINESS_OPERATIONS' AND dbo.CapabilityLeadHasGrants(@account,@actor)=1 AND EXISTS (
  SELECT 1 FROM dbo.BusinessResponsibility r
  JOIN dbo.BusinessResponsibilityIssuerScope s ON s.account_id=r.account_id AND s.responsibility_id=r.id
  CROSS APPLY OPENJSON(s.issuer_ids) i
  JOIN dbo.CredentialProvider p ON p.account_id=r.account_id AND p.id=TRY_CONVERT(uniqueidentifier,i.value) AND p.active=1
  WHERE r.account_id=@account AND r.person_id=@actor AND r.bundle='BUSINESS_OPERATIONS'
   AND r.effect='ALLOW' AND r.active=1 AND (r.valid_until IS NULL OR r.valid_until>SYSUTCDATETIME())
   AND dbo.BusinessScopeValid(@account,r.scope_kind,r.scope_id)=1
   AND NOT EXISTS (
    SELECT 1 FROM dbo.BusinessApprovalAssignment d
    WHERE d.account_id=@account AND d.person_id=@actor AND d.effect='DENY' AND d.active=1
     AND dbo.BusinessScopeCovers(@account,d.scope_kind,d.scope_id,r.scope_kind,r.scope_id)=1
     AND (d.all_issuers=1 OR EXISTS (
      SELECT 1 FROM OPENJSON(d.issuer_ids) denied WHERE TRY_CONVERT(uniqueidentifier,denied.value)=p.id
     ))
   )
 ) RETURN 1;
 RETURN 0;
END;
GO

-- Resolve quota limits before acquiring the workspace ledger lock.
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
   SELECT @actor_limit=MAX(CASE WHEN e.person_id=@actor_id THEN limits.token_limit ELSE 0 END),
    @workspace_limit=SUM(CONVERT(bigint,limits.token_limit))
   FROM #eligible e
   LEFT JOIN (SELECT person_id,MAX(token_limit) AS token_limit FROM #responsibility_limits GROUP BY person_id) r ON r.person_id=e.person_id
   CROSS APPLY (SELECT MAX(v.token_limit) AS token_limit FROM
    (VALUES (e.custom_limit),(ISNULL(r.token_limit,0))) v(token_limit)) assigned
   CROSS APPLY (VALUES (COALESCE(NULLIF(assigned.token_limit,0),CASE WHEN @baseline=1 THEN @employee ELSE 0 END))) limits(token_limit);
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
GRANT EXECUTE ON dbo.AiTokenBudget TO [skill_management_runtime];
GO

-- Durable exact-payload SEND replay and event-specific notification text.
-- No response/review replay or new permissions. Migration 058 remains immutable.
CREATE OR ALTER PROCEDURE dbo.CertificationRecommendations @account_id uniqueidentifier,@actor_id uniqueidentifier,@action varchar(20),@payload nvarchar(max)
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF ISJSON(@payload)<>1 OR DATALENGTH(@payload)>20000 OR @action NOT IN('OPTIONS','LIST','SEND','ACCEPT','DECLINE','DISCUSS','NOTIFICATIONS') THROW 51000,'Invalid recommendation.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 THROW 51003,'Profile denied.',1;
 DECLARE @id uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.id')),
  @person uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.personId')),
  @revision int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.revision')),
  @view varchar(10)=ISNULL(JSON_VALUE(@payload,'$.view'),'received'),
  @page int=ISNULL(TRY_CONVERT(int,JSON_VALUE(@payload,'$.page')),1),
  @search nvarchar(100)=ISNULL(JSON_VALUE(@payload,'$.search'),N''),
  @message nvarchar(2000)=ISNULL(JSON_VALUE(@payload,'$.message'),N'');
 IF @action='OPTIONS' BEGIN
  IF dbo.AccessCan(@account_id,@actor_id,'learning.recommend',0)<>1 THROW 51003,'Recommendation denied.',1;
  SELECT TOP(25) p.person_id AS id,p.display_name AS name,p.employee_code AS employeeCode FROM dbo.AccessPerson p
  WHERE p.account_id=@account_id AND dbo.CertificationRecommendationCan(@account_id,@actor_id,p.person_id)=1
   AND (CHARINDEX(@search,p.display_name)>0 OR CHARINDEX(@search,p.employee_code)>0)
  ORDER BY p.display_name,p.person_id;RETURN;
 END;
 IF @action='NOTIFICATIONS' BEGIN
  SELECT TOP(30) 'cert-recommendation-'+CONVERT(varchar(36),e.id)+'-'+CONVERT(varchar(10),e.revision) AS id,
   e.created_at AS at,
   CASE WHEN e.action='SEND' THEN sender.display_name+N' recommended a certification'
    ELSE recipient.display_name+CASE e.action WHEN 'ACCEPT' THEN N' accepted a certification recommendation'
     WHEN 'DECLINE' THEN N' declined a certification recommendation' ELSE N' requested a discussion about a certification recommendation' END END AS title,
   r.certification_name+CASE WHEN e.action='SEND' THEN N' · '+LEFT(r.reason,180)
    WHEN LEN(LTRIM(RTRIM(e.message)))>0 THEN N' · '+LEFT(e.message,180) ELSE N'' END AS body,
   CASE WHEN e.action='SEND' THEN '/certifications?tab=recommendations&recommendation='+CONVERT(varchar(36),r.id)
    ELSE '/skill-reviews?type=certifications&tab=recommendations&direction=sent&recommendation='+CONVERT(varchar(36),r.id) END AS href
  FROM dbo.CertificationRecommendationEvent e JOIN dbo.CertificationRecommendation r ON r.account_id=e.account_id AND r.id=e.id
   JOIN dbo.AccessPerson sender ON sender.account_id=r.account_id AND sender.person_id=r.sender_id
   JOIN dbo.AccessPerson recipient ON recipient.account_id=r.account_id AND recipient.person_id=r.person_id
  WHERE e.account_id=@account_id AND ((e.action='SEND' AND r.person_id=@actor_id AND dbo.AccessCan(@account_id,@actor_id,'learning.view',1)=1)
   OR (e.action<>'SEND' AND r.sender_id=@actor_id AND dbo.AccessCan(@account_id,@actor_id,'learning.recommend',0)=1
    AND dbo.CertificationRecommendationCan(@account_id,@actor_id,r.person_id)=1))
  ORDER BY e.created_at DESC,e.revision DESC;RETURN;
 END;
 IF @action='LIST' BEGIN
  IF @view NOT IN('received','sent') OR @page NOT BETWEEN 1 AND 1000 THROW 51000,'Invalid filters.',1;
  IF @view='sent' AND dbo.AccessCan(@account_id,@actor_id,'learning.recommend',0)<>1 OR @view='received' AND dbo.AccessCan(@account_id,@actor_id,'learning.view',1)<>1 THROW 51003,'Recommendations unavailable.',1;
  SELECT r.id INTO #visible FROM dbo.CertificationRecommendation r JOIN dbo.AccessPerson p ON p.account_id=r.account_id AND p.person_id=CASE WHEN @view='sent' THEN r.person_id ELSE r.sender_id END
  WHERE r.account_id=@account_id AND ((@view='sent' AND r.sender_id=@actor_id AND dbo.CertificationRecommendationCan(@account_id,@actor_id,r.person_id)=1)
   OR (@view='received' AND r.person_id=@actor_id AND dbo.AccessCan(@account_id,r.sender_id,'profile.view',1)=1))
   AND (@id IS NULL OR r.id=@id) AND (@search=N'' OR CHARINDEX(@search,r.certification_name)>0 OR CHARINDEX(@search,p.display_name)>0);
  SELECT COUNT(*) AS total,CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,@actor_id,'learning.recommend',0)=1 THEN 1 ELSE 0 END) AS canSend FROM #visible;
  SELECT r.id,r.revision,r.person_id AS personId,recipient.display_name AS personName,recipient.employee_code AS employeeCode,
   r.sender_id AS senderId,sender.display_name AS senderName,r.certification_name AS certificationName,r.provider,r.category,r.reason,r.credential_url AS credentialUrl,
   CONVERT(varchar(10),r.target_date,23) AS targetDate,r.status,r.response,r.updated_at AS updatedAt,
   CONVERT(bit,CASE WHEN @view='received' AND r.status IN('PENDING','DISCUSSION') AND dbo.AccessCan(@account_id,@actor_id,'learning.manage',1)=1 THEN 1 ELSE 0 END) AS canRespond
  FROM #visible v JOIN dbo.CertificationRecommendation r ON r.account_id=@account_id AND r.id=v.id
   JOIN dbo.AccessPerson recipient ON recipient.account_id=r.account_id AND recipient.person_id=r.person_id
   JOIN dbo.AccessPerson sender ON sender.account_id=r.account_id AND sender.person_id=r.sender_id
  ORDER BY r.updated_at DESC,r.id OFFSET ((@page-1)*20) ROWS FETCH NEXT 20 ROWS ONLY;RETURN;
 END;
 BEGIN TRY
 BEGIN TRANSACTION;
 IF @action='SEND' BEGIN
  -- Access/reporting mutations also lock this row: bind the decision to this transaction.
  DECLARE @workspace int;
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
  IF @workspace IS NULL THROW 51004,'Workspace unavailable.',1;
  DECLARE @name nvarchar(200)=JSON_VALUE(@payload,'$.certificationName'),@provider nvarchar(120)=JSON_VALUE(@payload,'$.provider'),
   @category nvarchar(80)=JSON_VALUE(@payload,'$.category'),@reason nvarchar(2000)=JSON_VALUE(@payload,'$.reason'),
   @url nvarchar(1000)=ISNULL(JSON_VALUE(@payload,'$.credentialUrl'),N''),@target date=TRY_CONVERT(date,JSON_VALUE(@payload,'$.targetDate'),23);
  IF @id IS NULL OR @person IS NULL OR dbo.CertificationRecommendationCan(@account_id,@actor_id,@person)<>1 THROW 51003,'Direct manager recommendation unavailable.',1;
  IF @name IS NULL OR LEN(LTRIM(RTRIM(@name)))=0 OR LEN(@name)>200 OR @provider IS NULL OR LEN(@provider)>120 OR @category IS NULL OR LEN(@category)>80
   OR @reason IS NULL OR LEN(LTRIM(RTRIM(@reason)))=0 OR LEN(@reason)>2000 OR LEN(@url)>1000 OR JSON_VALUE(@payload,'$.targetDate') IS NOT NULL AND @target IS NULL
   OR @url<>N'' AND (@url NOT LIKE N'https://%._%' OR @url LIKE N'% %') THROW 51000,'Check the certification recommendation.',1;
  -- Recheck current authorization above before replaying a committed SEND.
  -- The primary key range lock serializes concurrent retries across API instances.
  IF EXISTS(SELECT 1 FROM dbo.CertificationRecommendation WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND id=@id) BEGIN
   IF NOT EXISTS(SELECT 1 FROM dbo.CertificationRecommendation WHERE account_id=@account_id AND id=@id
    AND sender_id=@actor_id AND person_id=@person
    AND certification_name COLLATE Latin1_General_100_BIN2=@name COLLATE Latin1_General_100_BIN2 AND DATALENGTH(certification_name)=DATALENGTH(@name)
    AND provider COLLATE Latin1_General_100_BIN2=@provider COLLATE Latin1_General_100_BIN2 AND DATALENGTH(provider)=DATALENGTH(@provider)
    AND category COLLATE Latin1_General_100_BIN2=@category COLLATE Latin1_General_100_BIN2 AND DATALENGTH(category)=DATALENGTH(@category)
    AND reason COLLATE Latin1_General_100_BIN2=@reason COLLATE Latin1_General_100_BIN2 AND DATALENGTH(reason)=DATALENGTH(@reason)
    AND credential_url COLLATE Latin1_General_100_BIN2=@url COLLATE Latin1_General_100_BIN2 AND DATALENGTH(credential_url)=DATALENGTH(@url)
    AND (target_date=@target OR target_date IS NULL AND @target IS NULL))
    THROW 51009,'Operation ID already belongs to a different recommendation.',1;
   COMMIT;SELECT CONVERT(bit,1) AS saved,@id AS id;RETURN;
  END;
  INSERT dbo.CertificationRecommendation(account_id,id,sender_id,person_id,certification_name,provider,category,reason,credential_url,target_date,status,revision)
   VALUES(@account_id,@id,@actor_id,@person,@name,@provider,@category,@reason,@url,@target,'PENDING',1);
  INSERT dbo.CertificationRecommendationEvent(account_id,id,revision,actor_id,person_id,action,message) VALUES(@account_id,@id,1,@actor_id,@person,'SEND',@reason);
  COMMIT;SELECT CONVERT(bit,1) AS saved,@id AS id;RETURN;
 END;
 IF @action IN('ACCEPT','DECLINE','DISCUSS') BEGIN
  IF @id IS NULL OR @revision IS NULL OR @revision<1 OR dbo.AccessCan(@account_id,@actor_id,'learning.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'learning.manage',1)<>1 THROW 51003,'Personal recommendation response unavailable.',1;
  DECLARE @status varchar(20);
  SELECT @status=status,@person=person_id FROM dbo.CertificationRecommendation WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND id=@id;
  IF @person<>@actor_id OR @status IS NULL THROW 51004,'Recommendation unavailable.',1;
  IF @revision<>(SELECT revision FROM dbo.CertificationRecommendation WHERE account_id=@account_id AND id=@id) OR @status NOT IN('PENDING','DISCUSSION') THROW 51009,'Recommendation changed.',1;
  IF LEN(@message)>2000 OR @action='DISCUSS' AND LEN(LTRIM(RTRIM(@message)))=0 THROW 51000,'Add a response message.',1;
  UPDATE dbo.CertificationRecommendation SET status=CASE @action WHEN 'ACCEPT' THEN 'ACCEPTED' WHEN 'DECLINE' THEN 'DECLINED' ELSE 'DISCUSSION' END,
   response=@message,revision=revision+1,updated_at=SYSUTCDATETIME() WHERE account_id=@account_id AND id=@id;
  INSERT dbo.CertificationRecommendationEvent(account_id,id,revision,actor_id,person_id,action,message)
   VALUES(@account_id,@id,@revision+1,@actor_id,@person,@action,@message);
  COMMIT;SELECT CONVERT(bit,1) AS saved;RETURN;
 END;
 THROW 51000,'Invalid recommendation action.',1;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH;
END;
GO

-- Include record owners in person-filtered audit results and roll back cancelled reads.
CREATE OR ALTER PROCEDURE dbo.ReadAccessAuditPage
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@before int=NULL,@person_id uniqueidentifier=NULL,
 @query nvarchar(100)=N'',@page_size int=25,@include_details bit=0 AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 IF @page_size NOT BETWEEN 1 AND 50 OR (@before IS NOT NULL AND @before<1) THROW 51000,'Invalid activity page.',1;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)=0 OR dbo.AccessCan(@account_id,@actor_id,'audit.view',0)=0 THROW 51003,'Activity access denied.',1;
 SELECT @revision AS revision;
 SELECT TOP(@page_size+1) e.actor_id AS actorId,e.action,e.target_id AS targetId,e.occurred_at AS at,e.revision,
 p.display_name AS actorName,labels.targetName,
 CASE WHEN @include_details=1 THEN e.before_json ELSE NULL END AS [before],
 CASE WHEN @include_details=1 THEN e.after_json ELSE NULL END AS [after],
 CASE WHEN @include_details=1 AND e.action='capability.decide' THEN (
   SELECT i.kind,i.needsReview,i.status,i.feedback,
    CASE WHEN i.kind='SKILL' THEN JSON_VALUE(s.snapshot_json,'$.skill_name')
         WHEN i.kind='CERTIFICATION' THEN JSON_VALUE(s.snapshot_json,'$.certification_name') END AS name
   FROM OPENJSON(e.after_json,'$.items') WITH (
     kind varchar(20),id uniqueidentifier,needsReview bit,status varchar(20) '$.decision.status',feedback nvarchar(2000) '$.decision.feedback'
   ) i
   LEFT JOIN dbo.CapabilitySubmissionItem s ON s.account_id=e.account_id AND s.submission_id=e.target_id
     AND s.kind=i.kind AND s.record_id=i.id
   WHERE i.kind IN ('SKILL','CERTIFICATION') AND i.needsReview=1
   ORDER BY i.kind,i.id FOR JSON PATH
 ) END AS decisionItems,
 CASE WHEN @include_details=1 THEN (
   SELECT DISTINCT r.kind,r.id,COALESCE(person_ref.display_name,node_ref.display_name,role_ref.display_name,
     skill_ref.display_name COLLATE DATABASE_DEFAULT) AS name
   FROM (VALUES(e.before_json),(e.after_json)) snapshot(payload)
   CROSS APPLY (
      SELECT f.kind,TRY_CONVERT(uniqueidentifier,JSON_VALUE(snapshot.payload,f.path)) AS id
      FROM (VALUES('person','$.managerId'),('person','$.reviewer_id'),('organization','$.departmentId'),
        ('organization','$.teamId'),('skill','$.primaryCapabilityId')) f(kind,path)
      UNION ALL
      SELECT 'template',TRY_CONVERT(uniqueidentifier,CASE WHEN j.type=1 THEN j.value
        ELSE JSON_VALUE(CASE WHEN j.type=5 THEN j.value END,'$.id') END)
      FROM OPENJSON(snapshot.payload,'$.roles') j
      UNION ALL
      SELECT 'template',TRY_CONVERT(uniqueidentifier,j.value) FROM OPENJSON(snapshot.payload,'$.roleIds') j
   ) r
   LEFT JOIN dbo.AccessPerson person_ref ON r.kind='person' AND person_ref.account_id=e.account_id AND person_ref.person_id=r.id
   LEFT JOIN dbo.AccessOrgNode node_ref ON r.kind='organization' AND node_ref.account_id=e.account_id AND node_ref.node_id=r.id
   LEFT JOIN dbo.AccountRole role_ref ON r.kind='template' AND role_ref.account_id=e.account_id AND role_ref.role_id=r.id
   LEFT JOIN dbo.SkillCatalogue skill_ref ON r.kind='skill' AND skill_ref.account_id=e.account_id AND skill_ref.skill_id=r.id
   WHERE COALESCE(person_ref.person_id,node_ref.node_id,role_ref.role_id,skill_ref.skill_id) IS NOT NULL
   FOR JSON PATH
 ) END AS referenceNames
 FROM dbo.AccessAudit e
 OUTER APPLY (SELECT
 CASE WHEN e.action IN ('business.responsibility','business.membership') THEN TRY_CONVERT(uniqueidentifier,COALESCE(JSON_VALUE(e.after_json,'$.personId'),JSON_VALUE(e.after_json,'$.person_id'))) END AS after_person,
 CASE WHEN e.action IN ('business.responsibility','business.membership') THEN TRY_CONVERT(uniqueidentifier,COALESCE(JSON_VALUE(e.before_json,'$.personId'),JSON_VALUE(e.before_json,'$.person_id'))) END AS before_person) subjects
 LEFT JOIN dbo.AccessPerson p ON p.account_id=e.account_id AND p.person_id=e.actor_id
 LEFT JOIN dbo.AccessPerson target ON target.account_id=e.account_id AND target.person_id=e.target_id
 LEFT JOIN dbo.AccessPerson subject ON subject.account_id=e.account_id AND subject.person_id=COALESCE(subjects.after_person,subjects.before_person)
 LEFT JOIN dbo.AccountRole r ON r.account_id=e.account_id AND r.role_id=e.target_id
 LEFT JOIN dbo.AccessOrgNode org ON org.account_id=e.account_id AND org.node_id=e.target_id AND e.action LIKE 'organization.node.%'
 LEFT JOIN dbo.SkillCatalogue skill ON skill.account_id=e.account_id AND skill.skill_id=e.target_id AND e.action IN ('skill.created','skill.updated')
 LEFT JOIN dbo.SkillClaimDraft claim ON claim.account_id=e.account_id AND claim.claim_id=e.target_id AND e.action LIKE 'claim.%'
 LEFT JOIN dbo.CertificationRecord cert ON cert.account_id=e.account_id AND cert.id=e.target_id AND e.action LIKE 'certification.%'
 LEFT JOIN dbo.CapabilitySubmission submission ON submission.account_id=e.account_id AND submission.id=e.target_id AND e.action LIKE 'capability.%'
 LEFT JOIN dbo.DomainExperience experience ON experience.account_id=e.account_id AND experience.id=e.target_id AND e.action LIKE 'domain-experience.%'
 LEFT JOIN dbo.DomainExperienceTerm domain ON domain.account_id=e.account_id AND domain.id=COALESCE(TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.after_json,'$.domain_id')),TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.before_json,'$.domain_id')),experience.domain_id) AND domain.kind='DOMAIN' AND e.action LIKE 'domain-experience.%'
 LEFT JOIN dbo.DomainExperienceRequest domain_request ON domain_request.account_id=e.account_id AND domain_request.id=e.target_id AND e.action LIKE 'domain-catalogue.%' AND e.action<>'domain-catalogue.created'
 LEFT JOIN dbo.DomainExperienceTerm domain_term ON domain_term.account_id=e.account_id AND domain_term.id=e.target_id AND e.action='domain-catalogue.created'
 CROSS APPLY (SELECT CASE
   WHEN e.action LIKE 'domain-experience.%' THEN COALESCE(domain.name,N'Domain experience claim')
   WHEN e.action LIKE 'domain-catalogue.%' THEN COALESCE(JSON_VALUE(e.after_json,'$.name'),JSON_VALUE(e.before_json,'$.name'),domain_request.name,domain_term.name,N'Domain catalogue entry')
   WHEN e.action LIKE 'capability.%' THEN N'Capability submission'
   WHEN e.action IN ('claim.submitted','claim.approved','claim.rejected','claim.changes_requested') THEN
     COALESCE(JSON_VALUE(e.after_json,'$.skill_name'),JSON_VALUE(e.before_json,'$.skill_name'),N'Skill claim')
   WHEN e.action LIKE 'claim.%' THEN N'Skill claim'
   WHEN e.action IN ('certification.submitted','certification.approved','certification.rejected','certification.changes_requested') THEN
     COALESCE(JSON_VALUE(e.after_json,'$.certification_name'),JSON_VALUE(e.before_json,'$.certification_name'),N'Certificate record')
   WHEN e.action LIKE 'certification.%' THEN N'Certificate record'
 END AS record_name) audited
 LEFT JOIN dbo.AccessPerson record_owner ON record_owner.account_id=e.account_id
   AND record_owner.person_id=COALESCE(claim.person_id,cert.person_id,submission.person_id,experience.person_id,domain_request.person_id,CASE WHEN e.action LIKE 'domain-experience.%' OR e.action LIKE 'domain-catalogue.%' OR e.action LIKE 'claim.%' OR e.action LIKE 'capability.%' OR e.action LIKE 'certification.%' THEN COALESCE(TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.after_json,'$.person_id')),TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.before_json,'$.person_id'))) END)
 CROSS APPLY (SELECT CASE WHEN audited.record_name IS NOT NULL
   THEN CONCAT_WS(N' · ',audited.record_name,record_owner.display_name)
   ELSE COALESCE(subject.display_name,target.display_name,r.display_name,org.display_name,skill.display_name COLLATE DATABASE_DEFAULT)
 END AS targetName) labels
 WHERE e.account_id=@account_id AND e.revision<=@revision AND (@before IS NULL OR e.revision<@before)
 AND (@person_id IS NULL OR e.target_id=@person_id OR subjects.after_person=@person_id OR subjects.before_person=@person_id OR record_owner.person_id=@person_id)
 AND (@query=N'' OR CHARINDEX(@query,CONCAT(e.action,N' ',REPLACE(REPLACE(e.action,'.',' '),'_',' '),N' ',p.display_name,N' ',labels.targetName,N' ',CONVERT(nvarchar(36),e.target_id),N' ',CONVERT(nvarchar(36),e.actor_id)))>0)
 ORDER BY e.revision DESC;
 COMMIT TRANSACTION;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ReadAccessAuditPage TO [skill_management_runtime];
GO

-- Preserve the installed authorization, result shape and read transaction.
DECLARE @definition nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessPeopleSearch',N'P')),CHAR(13),N'');
DECLARE @old nvarchar(max)=REPLACE(N'SELECT TOP(0) p.person_id,c.type,c.name,c.criterion,c.matched INTO #criteria FROM #people p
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
 CREATE CLUSTERED INDEX IX_MatchingPerson ON #criteria(person_id);',CHAR(13),N'');
IF @definition IS NULL OR CHARINDEX(@old,@definition)=0
 THROW 51000,'Unexpected BusinessPeopleSearch matching query.',1;
SET @definition=REPLACE(@definition,@old,N'-- Match validated requirements in sets and apply the issuer rule only to candidate hits.
 SELECT c.skill_id,c.display_name,TRY_CONVERT(int,JSON_VALUE(s.value,''$.minRank'')) AS min_rank,
  ''Four-level framework manager-reviewed proficiency L''+JSON_VALUE(s.value,''$.minRank'')+'' or above'' AS criterion
 INTO #requiredSkills FROM OPENJSON(@skills) s JOIN dbo.SkillCatalogue c
  ON c.account_id=@account_id AND c.skill_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(s.value,''$.id''))
 JOIN dbo.SkillDefinitionVersion v ON v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision
 WHERE c.status=''PUBLISHED'' AND v.framework_id=''00000000-0000-4000-8000-000000000003'';

 SELECT p.person_id,CONVERT(varchar(13),''SKILL'') AS type,r.display_name AS name,
  CONVERT(nvarchar(4000),r.criterion) AS criterion,
  CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.SkillClaimDraft d JOIN dbo.SkillDefinitionVersion v
   ON v.account_id=d.account_id AND v.skill_id=d.skill_id AND v.definition_revision=d.definition_revision
   WHERE d.account_id=@account_id AND d.person_id=p.person_id AND d.skill_id=r.skill_id AND d.status=''APPROVED''
    AND v.framework_id=''00000000-0000-4000-8000-000000000003'' AND d.claimed_rank BETWEEN r.min_rank AND 4)
  THEN 1 ELSE 0 END) AS matched
 INTO #criteria FROM #people p CROSS JOIN #requiredSkills r;

 IF EXISTS(SELECT 1 FROM OPENJSON(@certs))
 BEGIN
  SELECT c.id,c.name,provider.name AS provider
   INTO #requiredCertificates FROM OPENJSON(@certs) s
   JOIN dbo.CredentialDefinition c ON c.account_id=@account_id AND c.id=TRY_CONVERT(uniqueidentifier,s.value) AND c.active=1
   JOIN dbo.CredentialProvider provider ON provider.account_id=c.account_id AND provider.id=c.provider_id AND provider.active=1;
  DECLARE @matchingDate date=CONVERT(date,SYSUTCDATETIME());
  SELECT DISTINCT d.person_id,c.id,c.provider INTO #candidateCertificates
   FROM #requiredCertificates c JOIN dbo.CurrentCertificationRecord d
    ON d.account_id=@account_id AND d.status=''APPROVED''
    AND d.certification_name COLLATE Latin1_General_100_CI_AS=c.name COLLATE Latin1_General_100_CI_AS
    AND d.provider COLLATE Latin1_General_100_CI_AS=c.provider COLLATE Latin1_General_100_CI_AS
   JOIN #people p ON p.person_id=d.person_id
   WHERE d.issue_date<=@matchingDate AND (d.expiry_date IS NULL OR d.expiry_date>=@matchingDate);
  DELETE FROM #candidateCertificates
   WHERE dbo.BusinessIssuerDenied(@account_id,@actor_id,person_id,provider)=1;
  CREATE UNIQUE CLUSTERED INDEX IX_CandidateCertificate ON #candidateCertificates(person_id,id);
  INSERT #criteria(person_id,type,name,criterion,matched)
   SELECT p.person_id,''CERTIFICATION'',c.name,
    ''Current manager-reviewed credential; exact master name and provider match (not issuer validation)'',
    CONVERT(bit,CASE WHEN hit.id IS NULL THEN 0 ELSE 1 END)
   FROM #people p CROSS JOIN #requiredCertificates c
   LEFT JOIN #candidateCertificates hit ON hit.person_id=p.person_id AND hit.id=c.id;
 END;
 CREATE CLUSTERED INDEX IX_MatchingPerson ON #criteria(person_id);');
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
