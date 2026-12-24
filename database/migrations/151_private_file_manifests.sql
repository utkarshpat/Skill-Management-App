-- Restore the authorized manifest outputs from 085 with current lead and issuer checks.
CREATE OR ALTER PROCEDURE dbo.CertificationImage
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@claim_id uniqueidentifier,@operation varchar(8)='READ',
 @expected_revision int=NULL,@evidence_id uniqueidentifier=NULL,@blob_name varchar(160)=NULL,@bytes int=NULL,@width int=NULL,@height int=NULL,
 @mime_type varchar(100)=NULL,@file_name nvarchar(255)=NULL
,@private_manifest nvarchar(max)=NULL OUTPUT
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @operation IS NULL OR @operation NOT IN('READ','CHECK','ADD','REMOVE') THROW 51000,'Invalid image operation.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace int,@owner uniqueidentifier,@status varchar(20),@revision int,@can_upload bit=0,@before nvarchar(max);
 SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
 IF @workspace IS NULL THROW 51004,'Workspace unavailable.',1;
 SELECT @owner=person_id,@status=status,@revision=revision FROM dbo.CertificationRecord WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id AND id=@claim_id;
 IF @owner IS NULL THROW 51004,'Certification unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Certification access denied.',1;
 IF @owner=@actor_id BEGIN
  IF dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)=1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)=1 AND @status IN('DRAFT','CHANGES_REQUESTED','REJECTED') SET @can_upload=1;
 END ELSE IF dbo.CertificationCanReview(@account_id,@actor_id,@claim_id)<>1 AND (@operation<>'READ' OR dbo.CapabilityLeadCanReviewCredential(@account_id,@actor_id,@claim_id)<>1) THROW 51003,'Assigned file unavailable.',1;
 IF @operation IN('CHECK','ADD','REMOVE') BEGIN
  IF @can_upload<>1 THROW 51003,'File changes unavailable.',1;
  IF @expected_revision IS NULL OR @revision<>@expected_revision THROW 51009,'Certification changed.',1;
 END;
 IF @operation IN('ADD','REMOVE') BEGIN
  SELECT @before=(SELECT evidence_id AS fileId,mime_type AS mimeType,bytes FROM dbo.CertificationImageRecord WHERE account_id=@account_id AND certification_id=@claim_id AND active=1 FOR JSON PATH);
  IF @operation='ADD' AND (@evidence_id IS NULL OR @blob_name IS NULL OR @blob_name<>LOWER(CONVERT(varchar(36),@account_id)+'/certifications/'+CONVERT(varchar(36),@claim_id)+'/'+CONVERT(varchar(36),@evidence_id))
   OR @bytes IS NULL OR @bytes NOT BETWEEN 1 AND 5242880
   OR @mime_type NOT IN('image/webp','application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain')
   OR @file_name IS NULL OR LEN(@file_name)=0 OR LEN(@file_name)>255
   OR @mime_type='image/webp' AND (@width IS NULL OR @width NOT BETWEEN 1 AND 1920 OR @height IS NULL OR @height NOT BETWEEN 1 AND 1920)
   OR @mime_type<>'image/webp' AND (@width IS NOT NULL OR @height IS NOT NULL)) THROW 51000,'Invalid certificate file.',1;
  UPDATE dbo.CertificationImageRecord SET active=0 WHERE account_id=@account_id AND certification_id=@claim_id AND active=1;
  IF @operation='ADD' INSERT dbo.CertificationImageRecord(account_id,certification_id,evidence_id,blob_name,bytes,width,height,mime_type,file_name)
   VALUES(@account_id,@claim_id,@evidence_id,@blob_name,@bytes,@width,@height,@mime_type,@file_name);
  UPDATE dbo.CertificationRecord SET revision=revision+1,updated_at=SYSUTCDATETIME() WHERE account_id=@account_id AND id=@claim_id;
  UPDATE dbo.AccessWorkspace SET revision=revision+1 WHERE account_id=@account_id;
  INSERT dbo.AccessAudit(account_id,revision,actor_id,action,target_id,before_json,after_json) VALUES(@account_id,@workspace+1,@actor_id,CASE @operation WHEN 'ADD' THEN 'certification.file.saved' ELSE 'certification.file.removed' END,@claim_id,@before,(SELECT @evidence_id AS fileId,@mime_type AS mimeType,@bytes AS bytes FOR JSON PATH,WITHOUT_ARRAY_WRAPPER));
  SET @revision=@revision+1;
 END;
 SELECT @revision AS revision,@can_upload AS canUpload;
 SELECT evidence_id AS id,blob_name AS blobName,bytes,width,height,mime_type AS mimeType,file_name AS fileName
 FROM dbo.CertificationImageRecord WHERE account_id=@account_id AND certification_id=@claim_id AND active=1;
 IF @private_manifest IS NOT NULL
  SET @private_manifest=(SELECT JSON_QUERY((SELECT evidence_id AS id,blob_name AS blobName,bytes,width,height,mime_type AS mimeType,file_name AS fileName
 FROM dbo.CertificationImageRecord WHERE account_id=@account_id AND certification_id=@claim_id AND active=1 FOR JSON PATH)) AS items FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.BusinessRecordFiles
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@kind varchar(20),@id uniqueidentifier,
 @private_manifest nvarchar(max)=NULL OUTPUT AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 DECLARE @workspace int,@owner uniqueidentifier,@status varchar(20),@revision int,@submission int,@references nvarchar(2000)=N'',@issuer nvarchar(120);
 SELECT @workspace=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.BusinessHasAccess(@account_id,@actor_id)<>1 OR dbo.BusinessLegacyDenied(@account_id,@actor_id,'evidence.view')=1 THROW 51003,'Scoped file access denied.',1;
 IF @kind='skills' SELECT @owner=person_id,@status=status,@revision=revision,@references=evidence FROM dbo.SkillClaimDraft WITH(HOLDLOCK) WHERE account_id=@account_id AND claim_id=@id;
 ELSE IF @kind='certifications' SELECT @owner=person_id,@status=status,@revision=revision,@issuer=provider FROM dbo.CertificationRecord WITH(HOLDLOCK) WHERE account_id=@account_id AND id=@id;
 ELSE THROW 51000,'Choose a skill or certification record.',1;
 IF @owner IS NULL OR @status NOT IN('SUBMITTED','APPROVED') OR NOT EXISTS(SELECT 1 FROM dbo.BusinessVisiblePeople(@account_id,@actor_id,NULL) WHERE person_id=@owner) THROW 51003,'Submitted record unavailable in your current scope.',1;
 IF @kind='certifications' AND dbo.BusinessIssuerDenied(@account_id,@actor_id,@owner,@issuer)=1 THROW 51003,'Issuer outside current scope.',1;
 IF @kind='skills' BEGIN
  SELECT @submission=MAX(revision) FROM dbo.AccessAudit WHERE account_id=@account_id AND target_id=@id AND action='claim.submitted';
  IF @submission IS NULL THROW 51004,'Submitted evidence history unavailable.',1;
  SET @private_manifest=(SELECT @revision AS revision,@workspace AS workspaceRevision,@references AS [references],
   JSON_QUERY((SELECT e.evidence_id AS id,e.blob_name AS blobName,e.bytes,e.mime_type AS mimeType,e.file_name AS fileName
    FROM dbo.SkillClaimEvidence e WHERE e.account_id=@account_id AND e.claim_id=@id AND EXISTS(
     SELECT 1 FROM dbo.AccessAudit a WHERE a.account_id=e.account_id AND a.target_id=e.claim_id AND a.action='claim.evidence.added' AND a.revision<@submission
     AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(a.after_json,'$.evidenceId'))=e.evidence_id)
    ORDER BY e.created_at,e.evidence_id FOR JSON PATH)) AS items FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 END ELSE BEGIN
  SET @private_manifest=(SELECT @revision AS revision,@workspace AS workspaceRevision,N'' AS [references],
   JSON_QUERY((SELECT evidence_id AS id,blob_name AS blobName,bytes,mime_type AS mimeType,file_name AS fileName
    FROM dbo.CertificationImageRecord WHERE account_id=@account_id AND certification_id=@id AND active=1
    FOR JSON PATH)) AS items FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 END;
 SELECT @private_manifest AS json;
 COMMIT TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;THROW;END CATCH;
END;
GO
-- Preserve all subsequent workspace changes, including certificate-only submissions.
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CapabilitySubmissionWorkspace')),
 @old nvarchar(300)=N'e.bytes,''image/webp'' AS mimeType,''evidence.webp'' AS fileName FROM dbo.SkillClaimEvidence e',
 @new nvarchar(300)=N'e.bytes,e.mime_type AS mimeType,e.file_name AS fileName FROM dbo.SkillClaimEvidence e';
IF @definition IS NULL OR (CHARINDEX(@old,@definition)=0 AND CHARINDEX(@new,@definition)=0)
 THROW 51000,'Skill snapshot projection missing.',1;
IF CHARINDEX(@old,@definition)>0 BEGIN
 SET @definition=STUFF(@definition,1,CHARINDEX('PROCEDURE',@definition)-1,N'ALTER ');
 SET @definition=REPLACE(@definition,@old,@new);
 EXEC sys.sp_executesql @definition;
END;
GO
-- Correct metadata in place only for files already captured in the submission.
-- Keep original array order, unknown fields, and entries without matching evidence.
UPDATE i SET snapshot_json=JSON_MODIFY(i.snapshot_json,'$.files',JSON_QUERY(files.corrected))
FROM dbo.CapabilitySubmissionItem i
CROSS APPLY (
 SELECT N'['+STRING_AGG(CASE WHEN e.evidence_id IS NULL THEN f.value
   ELSE JSON_MODIFY(JSON_MODIFY(f.value,'$.mimeType',e.mime_type),'$.fileName',e.file_name) END,
   N',') WITHIN GROUP (ORDER BY CONVERT(int,f.[key]))+N']' AS corrected,
   COUNT(e.evidence_id) AS matches
 FROM OPENJSON(i.snapshot_json,'$.files') f
 LEFT JOIN dbo.SkillClaimEvidence e ON e.account_id=i.account_id AND e.claim_id=i.record_id
  AND e.evidence_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(f.value,'$.id'))
  AND e.blob_name=JSON_VALUE(f.value,'$.blobName')
  AND JSON_VALUE(f.value,'$.mimeType')='image/webp' AND JSON_VALUE(f.value,'$.fileName')='evidence.webp'
  AND (e.mime_type<>'image/webp' OR e.file_name<>'evidence.webp')
) files
WHERE i.kind='SKILL' AND files.matches>0;
GO
