-- Recheck the permissions used by these two reads without rebuilding hierarchy,
-- analytics scopes or demand capabilities. Other business reads keep full context checks.
CREATE OR ALTER PROCEDURE dbo.CheckBusinessReadAccess
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@operation varchar(20),
 @include_inactive bit=0
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY
  BEGIN TRANSACTION;
  IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
   SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
  ) THROW 51003,'Workspace denied.',1;
  DECLARE @revision int;
  SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
  IF @revision IS NULL OR dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1
   THROW 51003,'Personal access denied.',1;
  DECLARE @can_manage bit=CASE
   WHEN dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)=1
    AND dbo.AccessCan(@account_id,@actor_id,'users.manage',0)=1
    AND dbo.AccessCan(@account_id,@actor_id,'audit.view',0)=1 THEN 1 ELSE 0 END;
  IF @operation='ADMINISTRATION' BEGIN
   IF @can_manage<>1 THROW 51003,'Administration denied.',1;
  END ELSE IF @operation='MASTERS' BEGIN
   DECLARE @can_amend bit=dbo.BusinessAmendCan(@account_id,@actor_id);
   IF @can_manage<>1 AND @can_amend<>1 AND dbo.BusinessHasAccess(@account_id,@actor_id)<>1
    THROW 51003,'Business workspace denied.',1;
   DECLARE @can_manage_catalogue bit=CASE WHEN @can_manage=1
    AND dbo.AccessCan(@account_id,@actor_id,'skill.catalogue.manage',0)=1
    AND dbo.BusinessLegacyDenied(@account_id,@actor_id,'request.approve')=0 THEN 1 ELSE 0 END;
   IF @can_manage_catalogue<>1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1
    THROW 51003,'Catalogue access denied.',1;
   IF @include_inactive=1 AND @can_manage_catalogue<>1 AND @can_amend<>1
    THROW 51003,'Retired definition access denied.',1;
  END ELSE THROW 51000,'Invalid business read.',1;
  SELECT (SELECT @revision AS revision FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
  COMMIT;
  SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
  THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.CheckBusinessReadAccess TO [skill_management_runtime];
GO

-- Assemble credential mappings for the requested page after the filter and count.
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessWorkflow',N'P')),
 @mapping nvarchar(max)=N'COALESCE((SELECT ''[''+STRING_AGG(''"''+CONVERT(varchar(36),m.skill_id)+''"'','','')+'']'' FROM dbo.CredentialSkillMapping m WHERE m.account_id=d.account_id AND m.credential_id=d.id),''[]'')',
 @projection nvarchar(max)=N'JSON_QUERY(d.relatedSkillIds) AS relatedSkillIds FROM #definitions d ORDER BY name,id OFFSET (@page-1)*25 ROWS FETCH NEXT 25 ROWS ONLY';
IF @definition IS NULL OR CHARINDEX(N',JSON_QUERY('+@mapping+N') AS relatedSkillIds INTO #definitions',@definition)=0
 OR CHARINDEX(@projection,@definition)=0 THROW 51000,'Unexpected catalogue master projection.',1;
SET @definition=REPLACE(@definition,N',JSON_QUERY('+@mapping+N') AS relatedSkillIds INTO #definitions',N' INTO #definitions');
SET @definition=REPLACE(@definition,@projection,N'JSON_QUERY('+
 REPLACE(@mapping,N'm.account_id=d.account_id',N'm.account_id=@account_id')+
 N') AS relatedSkillIds FROM (
    SELECT * FROM #definitions ORDER BY name,id OFFSET (@page-1)*25 ROWS FETCH NEXT 25 ROWS ONLY
   ) d ORDER BY d.name,d.id');
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
