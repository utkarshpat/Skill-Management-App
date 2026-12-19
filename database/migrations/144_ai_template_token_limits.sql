-- Apply environment-configured template limits to the existing shared daily token ledger.
CREATE OR ALTER PROCEDURE dbo.AiTokenBudget
 @account_id uniqueidentifier, @actor_id uniqueidentifier, @reservation_id uniqueidentifier,
 @operation varchar(8), @tokens bigint, @template_limits nvarchar(max),
 @account_limit int=NULL
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace access denied.',1;
 IF @operation IS NULL OR @operation NOT IN ('reserve','settle') OR @tokens IS NULL OR @tokens<0
  THROW 51000,'Invalid AI token budget operation.',1;
 DECLARE @day date=CONVERT(date,SYSUTCDATETIME()), @reserved bigint, @locked int,
  @resource nvarchar(255)=N'ai-tokens:'+CONVERT(nvarchar(36),@account_id);
 BEGIN TRY
  BEGIN TRANSACTION;
  EXEC @locked=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
  IF @locked<0 THROW 51029,'AI token budget busy.',1;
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
   IF @tokens=0 OR @account_limit<1 OR ISNULL(ISJSON(@template_limits),0)<>1
    THROW 51000,'Invalid AI token limits.',1;
   DECLARE @employee int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.EMPLOYEE')),
    @admin int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.SYSTEM_ADMIN')),
    @analytics int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.BUSINESS_OPERATIONS')),
    @actor_limit int,@workspace_limit bigint;
   IF ISNULL(@employee,0)<1 THROW 51000,'Invalid Employee token limit.',1;

   ;WITH CustomLimits AS (
    SELECT r.person_id,MAX(TRY_CONVERT(int,t.value)) AS token_limit
    FROM OPENJSON(@template_limits) t
    JOIN dbo.AccountRole ar ON ar.account_id=@account_id
     AND ar.role_id=TRY_CONVERT(uniqueidentifier,t.[key])
    JOIN dbo.AccessPersonRole r ON r.account_id=ar.account_id AND r.role_id=ar.role_id
    GROUP BY r.person_id
   )
   SELECT @actor_limit=MAX(CASE WHEN p.person_id=@actor_id THEN limits.token_limit ELSE 0 END),
    @workspace_limit=SUM(CONVERT(bigint,limits.token_limit))
   FROM dbo.AccessPerson p
   LEFT JOIN CustomLimits custom ON custom.person_id=p.person_id
   CROSS APPLY (
    SELECT MAX(candidate.token_limit) AS token_limit
    FROM (VALUES (@employee),(ISNULL(custom.token_limit,0)),
     (CASE WHEN @admin>@employee AND dbo.TemplateFeatureAudience(@account_id,p.person_id,'SYSTEM_ADMIN')=1 THEN @admin ELSE 0 END),
     (CASE WHEN @analytics>@employee AND dbo.TemplateFeatureAudience(@account_id,p.person_id,'BUSINESS_OPERATIONS')=1 THEN @analytics ELSE 0 END)
    ) candidate(token_limit)
   ) limits
   WHERE p.account_id=@account_id AND p.active=1
    AND dbo.AccessCan(@account_id,p.person_id,'profile.view',1)=1;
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
