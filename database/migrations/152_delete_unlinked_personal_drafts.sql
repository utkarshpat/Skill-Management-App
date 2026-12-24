-- Delete only an unchanged, unsubmitted personal record with no dependent data.
-- This does not discard combined submissions or remove files, links, or history.
CREATE OR ALTER PROCEDURE dbo.DeleteUnlinkedPersonalDraft
 @account_id uniqueidentifier,
 @actor_id uniqueidentifier,
 @kind varchar(20),
 @id uniqueidentifier,
 @expected_revision int
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount
  WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace denied.',1;
 IF @id IS NULL OR @expected_revision IS NULL OR @expected_revision<1
  OR @kind IS NULL OR @kind NOT IN('SKILL','CERTIFICATION')
  THROW 51000,'Invalid draft or revision.',1;

 BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @workspace int,@owner uniqueidentifier,@revision int,@status varchar(20),
   @skill_id uniqueidentifier,@before nvarchar(max);
  SELECT @workspace=w.revision
  FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE'
  WHERE w.account_id=@account_id;
  IF @workspace IS NULL THROW 51004,'Workspace unavailable.',1;
  IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1
   OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1
   OR dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1
   OR dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)<>1
   THROW 51003,'Personal claim management denied.',1;

  IF @kind='SKILL'
   SELECT @owner=person_id,@revision=revision,@status=status,@skill_id=skill_id
   FROM dbo.SkillClaimDraft WITH(UPDLOCK,HOLDLOCK)
   WHERE account_id=@account_id AND claim_id=@id;
  ELSE
   SELECT @owner=person_id,@revision=revision,@status=status
   FROM dbo.CertificationRecord WITH(UPDLOCK,HOLDLOCK)
   WHERE account_id=@account_id AND id=@id;
  IF @owner IS NULL OR @owner<>@actor_id THROW 51004,'Draft unavailable.',1;
  IF @revision<>@expected_revision THROW 51009,'Draft changed. Refresh before retrying.',1;
  IF @status<>'DRAFT' THROW 51010,'Only unsubmitted drafts can be deleted.',1;

  IF EXISTS(
   SELECT 1 FROM dbo.CapabilitySubmissionItem WITH(UPDLOCK,HOLDLOCK)
   WHERE account_id=@account_id AND kind=@kind AND record_id=@id
  ) OR EXISTS(
   SELECT 1 FROM dbo.CapabilitySubmission b WITH(UPDLOCK,HOLDLOCK)
   CROSS APPLY OPENJSON(b.intake_json,CASE WHEN @kind='SKILL' THEN '$.skills' ELSE '$.certifications' END) j
   WHERE b.account_id=@account_id AND b.person_id=@actor_id
    AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(j.value,'$.id'))=@id
  ) OR (@kind='SKILL' AND EXISTS(
   SELECT 1 FROM dbo.CapabilitySubmission b WITH(UPDLOCK,HOLDLOCK)
   CROSS APPLY OPENJSON(b.intake_json,'$.certifications') c
   CROSS APPLY OPENJSON(c.value,'$.skillIds') s
   WHERE b.account_id=@account_id AND b.person_id=@actor_id
    AND TRY_CONVERT(uniqueidentifier,s.value)=@skill_id
  )) THROW 51010,'Draft is referenced by a submission.',1;

  IF EXISTS(
   SELECT 1 FROM dbo.SkillCertificationLink WITH(UPDLOCK,HOLDLOCK)
   WHERE account_id=@account_id
    AND ((@kind='SKILL' AND claim_id=@id) OR (@kind='CERTIFICATION' AND certification_id=@id))
  ) THROW 51010,'Draft has linked records.',1;

  IF @kind='SKILL'
  BEGIN
   IF EXISTS(SELECT 1 FROM dbo.SkillClaimEvidence WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND claim_id=@id)
    OR EXISTS(SELECT 1 FROM dbo.SkillClaimNotification WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND claim_id=@id)
    OR EXISTS(SELECT 1 FROM dbo.SkillStalenessReminder WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND claim_id=@id)
    THROW 51010,'Draft has evidence or history.',1;
   SELECT @before=(SELECT * FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND claim_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   DELETE dbo.SkillClaimDraft WHERE account_id=@account_id AND claim_id=@id;
  END
  ELSE
  BEGIN
   IF EXISTS(SELECT 1 FROM dbo.CertificationImageRecord WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND certification_id=@id)
    OR EXISTS(SELECT 1 FROM dbo.CapabilityIntakeFile WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND certification_id=@id)
    OR EXISTS(SELECT 1 FROM dbo.CertificationExpiryReminder WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND certification_id=@id)
    OR EXISTS(SELECT 1 FROM dbo.CertificationRecord WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND renewed_from_id=@id)
    THROW 51010,'Draft has evidence or history.',1;
   SELECT @before=(SELECT * FROM dbo.CertificationRecord WHERE account_id=@account_id AND id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   DELETE dbo.CertificationRecord WHERE account_id=@account_id AND id=@id;
  END;
  UPDATE dbo.AccessWorkspace SET revision=revision+1 WHERE account_id=@account_id;
  INSERT dbo.AccessAudit(account_id,revision,actor_id,target_id,action,before_json,after_json)
  VALUES(@account_id,@workspace+1,@actor_id,@id,
   CASE WHEN @kind='SKILL' THEN 'claim.draft.deleted' ELSE 'certification.draft.deleted' END,
   @before,N'{"deleted":true}');
  COMMIT TRANSACTION;
  SELECT @id AS id;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.DeleteUnlinkedPersonalDraft TO [skill_management_runtime];
GO
