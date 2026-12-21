-- Named assistant lookups filter by the saved skill name before paging.
CREATE OR ALTER PROCEDURE dbo.ReadOwnSkillStatus
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@name nvarchar(100),@page int=1
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace access denied.',1;
 IF NULLIF(TRIM(@name),N'') IS NULL OR @page IS NULL OR @page NOT BETWEEN 1 AND 100
  THROW 51000,'Invalid skill lookup.',1;
 BEGIN TRY
  BEGIN TRANSACTION;
  IF NOT EXISTS(SELECT 1 FROM dbo.AccessWorkspace w WITH(HOLDLOCK)
   JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id)
   OR ISNULL(dbo.AccessCan(@account_id,@actor_id,'profile.view',1),0)<>1
   OR ISNULL(dbo.AccessCan(@account_id,@actor_id,'skill.view',1),0)<>1
   THROW 51003,'Own skill access denied.',1;
  SELECT skill_name AS name,level_name AS level,status
   FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND person_id=@actor_id
    AND skill_name COLLATE Latin1_General_100_CI_AS=TRIM(@name)
   ORDER BY updated_at DESC,claim_id OFFSET ((@page-1)*25) ROWS FETCH NEXT 26 ROWS ONLY;
  COMMIT;
 END TRY BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ReadOwnSkillStatus TO [skill_management_runtime];
GO
