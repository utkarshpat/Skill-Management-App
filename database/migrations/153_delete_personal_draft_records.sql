-- One personal draft at a time. Preserve stored objects for the private-file inventory.
CREATE OR ALTER PROCEDURE dbo.DeletePersonalDraftRecord
 @account_id uniqueidentifier,
 @actor_id uniqueidentifier,
 @kind varchar(20),
 @id uniqueidentifier,
 @expected_revision int,
 @submission_id uniqueidentifier=NULL,
 @submission_revision int=NULL
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace denied.',1;
 IF @id IS NULL OR @kind IS NULL OR @kind NOT IN('SKILL','CERTIFICATION')
  OR @expected_revision IS NULL OR @expected_revision<1
  OR (@submission_id IS NULL AND @submission_revision IS NOT NULL)
  OR (@submission_id IS NOT NULL AND ISNULL(@submission_revision,0)<1)
  THROW 51000,'Invalid draft or revision.',1;
 BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @workspace int,@status varchar(20),@revision int;
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
  IF @workspace IS NULL OR dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1
   OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1
   OR dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1
   OR dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)<>1
   THROW 51003,'Personal claim management denied.',1;
  IF @kind='SKILL'
   SELECT @status=status,@revision=revision FROM dbo.SkillClaimDraft WITH(UPDLOCK,HOLDLOCK)
   WHERE account_id=@account_id AND person_id=@actor_id AND claim_id=@id;
  ELSE
   SELECT @status=status,@revision=revision FROM dbo.CertificationRecord WITH(UPDLOCK,HOLDLOCK)
   WHERE account_id=@account_id AND person_id=@actor_id AND id=@id;
  IF @status IS NULL THROW 51004,'Draft unavailable.',1;
  IF @revision<>@expected_revision THROW 51009,'Draft changed. Refresh before retrying.',1;
  IF @status<>'DRAFT' THROW 51010,'Only unsubmitted drafts can be deleted.',1;

  -- Older discarded single-item submissions are no longer exposed as active submissions.
  IF @submission_id IS NULL
  BEGIN
   SELECT @submission_id=b.id,@submission_revision=b.revision
   FROM dbo.CapabilitySubmissionItem i WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.CapabilitySubmission b WITH(UPDLOCK,HOLDLOCK)
    ON b.account_id=i.account_id AND b.id=i.submission_id
   WHERE i.account_id=@account_id AND i.kind=@kind AND i.record_id=@id
    AND b.person_id=@actor_id AND b.status='DISCARDED';
  END;

  IF @submission_id IS NOT NULL
  BEGIN
   IF NOT EXISTS(SELECT 1 FROM dbo.CapabilitySubmission WITH(UPDLOCK,HOLDLOCK)
    WHERE account_id=@account_id AND id=@submission_id AND person_id=@actor_id
     AND revision=@submission_revision AND status IN('DRAFT','DISCARDED') AND intake_json IS NULL AND reviewer_id IS NULL)
    THROW 51009,'Submission changed. Refresh before retrying.',1;
   IF EXISTS(SELECT 1 FROM dbo.CapabilitySubmissionItem WITH(UPDLOCK,HOLDLOCK)
    WHERE account_id=@account_id AND submission_id=@submission_id
     AND (kind<>@kind OR record_id<>@id OR needs_review<>1 OR snapshot_json IS NOT NULL OR decision_json IS NOT NULL))
    OR EXISTS(SELECT 1 FROM dbo.SkillCertificationLink WITH(UPDLOCK,HOLDLOCK)
     WHERE account_id=@account_id AND submission_id=@submission_id)
    OR EXISTS(SELECT 1 FROM dbo.CapabilityIntakeFile WITH(UPDLOCK,HOLDLOCK)
     WHERE account_id=@account_id AND submission_id=@submission_id AND (certification_id<>@id OR transferred=0))
    THROW 51010,'This draft contains other records or unfinished uploads. Edit the submission first.',1;
   DELETE dbo.CapabilitySubmissionItem WHERE account_id=@account_id AND submission_id=@submission_id
    AND kind=@kind AND record_id=@id;
   IF @@ROWCOUNT<>1 THROW 51009,'Submission changed. Refresh before retrying.',1;
   UPDATE dbo.CapabilitySubmission SET status='DISCARDED',revision=revision+1,updated_at=SYSUTCDATETIME()
    WHERE account_id=@account_id AND id=@submission_id;
   DELETE dbo.CapabilityIntakeFile WHERE account_id=@account_id AND submission_id=@submission_id
    AND certification_id=@id AND transferred=1;
  END;

  -- Detach only this draft's evidence. Any remaining dependencies cause a full rollback in 152.
  IF @kind='SKILL'
   DELETE dbo.SkillClaimEvidence WHERE account_id=@account_id AND claim_id=@id;
  ELSE
   DELETE dbo.CertificationImageRecord WHERE account_id=@account_id AND certification_id=@id;
  EXEC dbo.DeleteUnlinkedPersonalDraft @account_id,@actor_id,@kind,@id,@expected_revision;
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.DeletePersonalDraftRecord TO [skill_management_runtime];
GO
