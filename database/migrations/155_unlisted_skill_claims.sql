-- Keep unpublished identities on the claim. Only a published catalogue record can be approved.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
DECLARE @unique sysname;
SELECT @unique=k.name FROM sys.key_constraints k
WHERE k.parent_object_id=OBJECT_ID('dbo.SkillClaimDraft') AND k.type='UQ'
 AND INDEX_COL('dbo.SkillClaimDraft',k.unique_index_id,3)='skill_id';
IF @unique IS NULL THROW 51000,'Missing skill claim uniqueness constraint.',1;
DECLARE @drop nvarchar(300)=N'ALTER TABLE dbo.SkillClaimDraft DROP CONSTRAINT '+QUOTENAME(@unique);
EXEC sys.sp_executesql @drop;
ALTER TABLE dbo.SkillClaimDraft ALTER COLUMN skill_id uniqueidentifier NULL;
ALTER TABLE dbo.SkillClaimDraft ADD unlisted_type varchar(12) NULL,unlisted_vendor nvarchar(100) NULL;
GO
ALTER TABLE dbo.SkillClaimDraft ADD CONSTRAINT CK_SkillClaim_Identity CHECK(
 (skill_id IS NOT NULL AND unlisted_type IS NULL AND unlisted_vendor IS NULL)
 OR (skill_id IS NULL AND status<>'APPROVED' AND unlisted_type IS NOT NULL AND
 ((unlisted_type='TECHNICAL' AND unlisted_vendor IS NULL) OR
  (unlisted_type='FUNCTIONAL' AND unlisted_vendor IS NOT NULL AND LEN(TRIM(unlisted_vendor))>0)))
);
CREATE UNIQUE INDEX UX_SkillClaim_Listed ON dbo.SkillClaimDraft(account_id,person_id,skill_id) WHERE skill_id IS NOT NULL;
CREATE UNIQUE INDEX UX_SkillClaim_Unlisted ON dbo.SkillClaimDraft(account_id,person_id,skill_name) WHERE skill_id IS NULL;
GO
CREATE OR ALTER TRIGGER dbo.SkillCurrentFramework ON dbo.SkillClaimDraft AFTER INSERT,UPDATE AS BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted n LEFT JOIN deleted d ON d.account_id=n.account_id AND d.claim_id=n.claim_id
 WHERE n.skill_id IS NOT NULL AND (d.claim_id IS NULL OR d.skill_id IS NULL OR n.definition_revision<>d.definition_revision OR n.skill_id<>d.skill_id)
 AND NOT EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=n.account_id AND v.skill_id=n.skill_id AND v.definition_revision=n.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003'))
 THROW 51000,'Choose a skill aligned to the current four-level framework.',1;
END;
GO
CREATE OR ALTER FUNCTION dbo.UnlistedSkillStatus(@account uniqueidentifier,@claim uniqueidentifier)
RETURNS varchar(20) AS
BEGIN
 DECLARE @name nvarchar(100),@type varchar(12),@vendor nvarchar(100),@rank tinyint,@status varchar(20);
 SELECT @name=skill_name,@type=unlisted_type,@vendor=unlisted_vendor,@rank=claimed_rank
 FROM dbo.SkillClaimDraft WHERE account_id=@account AND claim_id=@claim;
 IF @type IS NULL RETURN 'LISTED';
 IF EXISTS(SELECT 1 FROM dbo.SkillCatalogue s JOIN dbo.SkillProficiencyLevel l
  ON l.account_id=s.account_id AND l.skill_id=s.skill_id AND l.rank=@rank
  WHERE s.account_id=@account AND s.status='PUBLISHED' AND s.display_name=@name
   AND s.skill_type=@type AND ISNULL(s.vendor,N'')=ISNULL(@vendor,N'')
   AND EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=s.account_id
    AND v.skill_id=s.skill_id AND v.definition_revision=s.definition_revision
    AND v.framework_id='00000000-0000-4000-8000-000000000003')) RETURN 'LISTED';
 SELECT TOP(1) @status=status FROM dbo.MasterAmendment
 WHERE account_id=@account AND type='SKILL' AND TRIM(JSON_VALUE(definition,'$.name')) COLLATE Latin1_General_100_CI_AS=@name
 ORDER BY CASE WHEN status='SUBMITTED' THEN 0 ELSE 1 END,created_at DESC,id;
 RETURN COALESCE(@status,'UNLISTED');
END;
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID('dbo.SaveOwnSkillClaim')),
 @anchor nvarchar(200)=N'IF @current_definition IS NULL THROW';
IF @sql IS NULL OR CHARINDEX(@anchor,@sql)=0 OR CHARINDEX(N'skill_id<>@skill',@sql)=0
 THROW 51000,'Unexpected skill draft procedure.',1;
SET @sql=REPLACE(@sql,N'''projects'',''evidence''',N'''projects'',''evidence'',''unlisted''');
SET @sql=REPLACE(@sql,@anchor,N'
 DECLARE @unlisted nvarchar(max)=JSON_QUERY(@payload,''$.unlisted''),@type varchar(12),@vendor nvarchar(100);
 IF @unlisted IS NOT NULL BEGIN
  SET @type=JSON_VALUE(@unlisted,''$.type'');
  SET @vendor=NULLIF(TRIM(JSON_VALUE(@unlisted,''$.vendor'')),N'''');
  SET @name=TRIM(JSON_VALUE(@unlisted,''$.name''));
  IF @skill<>@claim_id OR @definition<>1 OR @rank>4 OR @type IS NULL OR @type NOT IN(''TECHNICAL'',''FUNCTIONAL'')
   OR ISNULL(@name,N'''')=N'''' OR LEN(TRIM(JSON_VALUE(@unlisted,''$.name'')))>100
   OR LEN(TRIM(JSON_VALUE(@unlisted,''$.vendor'')))>100 OR (@type=''FUNCTIONAL'' AND @vendor IS NULL)
   OR (@type=''TECHNICAL'' AND @vendor IS NOT NULL) THROW 51000,''Invalid unlisted skill.'',1;
  IF NOT EXISTS(SELECT 1 FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND claim_id=@claim_id AND skill_id IS NULL)
   AND EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE account_id=@account_id AND display_name=@name AND status=''PUBLISHED'')
   THROW 51009,''This skill is already published. Select it in the catalogue.'',1;
  IF EXISTS(SELECT 1 FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND person_id=@actor_id AND skill_name=@name AND claim_id<>@claim_id)
   THROW 51009,''You already have a claim for this skill.'',1;
  SET @skill=NULL;
  SET @current_definition=1;
  SET @category=CASE @type WHEN ''FUNCTIONAL'' THEN N''Functional skills'' ELSE N''Technical skills'' END;
  SET @level=CHOOSE(@rank,N''Beginner'',N''Autonomous'',N''Experienced'',N''Expert'');
  SET @criteria=N''Pending catalogue publication'';
 END;
 '+@anchor);
SET @sql=REPLACE(@sql,N'skill_id<>@skill',N'(skill_id<>@skill OR (skill_id IS NULL AND @skill IS NOT NULL) OR (skill_id IS NOT NULL AND @skill IS NULL) OR (skill_id IS NULL AND (skill_name<>@name OR unlisted_type<>@type OR ISNULL(unlisted_vendor,N'''')<>ISNULL(@vendor,N''''))))');
SET @sql=REPLACE(@sql,N'person_id,skill_id,revision,definition_revision',N'person_id,skill_id,unlisted_type,unlisted_vendor,revision,definition_revision');
SET @sql=REPLACE(@sql,N'@actor_id,@skill,1,@definition',N'@actor_id,@skill,@type,@vendor,1,@definition');
IF CHARINDEX(N'@skill,@type,@vendor,1,@definition',@sql)=0 OR CHARINDEX(N'''evidence'',''unlisted''',@sql)=0
 THROW 51000,'Unexpected skill draft fields.',1;
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID('dbo.TransitionSkillClaim')),
 @anchor nvarchar(200)=N'SELECT @before=(SELECT * FROM dbo.SkillClaimDraft';
IF @sql IS NULL OR CHARINDEX(@anchor,@sql)=0 OR CHARINDEX(N'IF NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE',@sql)=0
 THROW 51000,'Unexpected skill decision procedure.',1;
SET @sql=REPLACE(@sql,N'IF NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE',N'IF @skill IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE');
SET @sql=REPLACE(@sql,@anchor,N'
 IF @skill IS NULL AND @action=''SUBMIT'' AND NOT EXISTS(
  SELECT 1 FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id
  WHERE i.account_id=@account_id AND i.record_id=@claim_id AND i.kind=''SKILL'' AND b.status=''SUBMITTING'' AND b.person_id=@actor_id)
  THROW 51003,''Submit the unlisted skill through the combined claim.'',1;
 '+@anchor);
SET @sql=REPLACE(@sql,N' UPDATE dbo.SkillClaimDraft SET revision=revision+1,status=',N'
 IF @skill IS NULL AND @action=''APPROVE'' BEGIN
  IF dbo.UnlistedSkillStatus(@account_id,@claim_id)<>''LISTED'' THROW 51019,''Publish this skill before approval.'',1;
  UPDATE c SET skill_id=s.skill_id,skill_name=s.display_name,category=s.category,definition_revision=s.definition_revision,
   level_name=l.display_name,level_description=l.description,unlisted_type=NULL,unlisted_vendor=NULL
  FROM dbo.SkillClaimDraft c JOIN dbo.SkillCatalogue s ON s.account_id=c.account_id AND s.display_name=c.skill_name COLLATE Latin1_General_100_CI_AS
   AND s.status=''PUBLISHED'' AND s.skill_type=c.unlisted_type AND ISNULL(s.vendor,N'''')=ISNULL(c.unlisted_vendor,N'''')
  JOIN dbo.SkillProficiencyLevel l ON l.account_id=s.account_id AND l.skill_id=s.skill_id AND l.rank=c.claimed_rank
  WHERE c.account_id=@account_id AND c.claim_id=@claim_id AND NOT EXISTS(SELECT 1 FROM dbo.SkillClaimDraft other
   WHERE other.account_id=c.account_id AND other.person_id=c.person_id AND other.skill_id=s.skill_id);
  IF @@ROWCOUNT<>1 THROW 51019,''The published skill is unavailable or already claimed.'',1;
 END;
 UPDATE dbo.SkillClaimDraft SET revision=revision+1,status=');
IF CHARINDEX(N'51019',@sql)=0 THROW 51000,'Unexpected skill approval update.',1;
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID('dbo.CapabilitySubmissionWorkspace')),
 @anchor nvarchar(200)=N'i.record_id AS id,s.skill_id AS skillId,';
IF @sql IS NULL OR CHARINDEX(@anchor,@sql)=0 OR CHARINDEX(N'x.skillId=s.skill_id',@sql)=0
 THROW 51000,'Unexpected combined claim procedure.',1;
SET @sql=REPLACE(@sql,N'x.skillId=s.skill_id',N'x.skillId=COALESCE(s.skill_id,s.claim_id)');
SET @sql=REPLACE(@sql,@anchor,N'i.record_id AS id,
 JSON_QUERY(CASE WHEN s.unlisted_type IS NOT NULL THEN (SELECT s.skill_name AS name,s.unlisted_type AS type,ISNULL(s.unlisted_vendor,N'''') AS vendor FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) END) AS unlisted,
 CASE WHEN b.status=''SUBMITTED'' AND i.needs_review=1 AND b.person_id<>@actor_id AND s.unlisted_type IS NOT NULL THEN dbo.UnlistedSkillStatus(s.account_id,s.claim_id) END AS catalogueStatus,
 s.skill_id AS skillId,');
SET @sql=REPLACE(@sql,N's.skill_id AS skillId',N'COALESCE(s.skill_id,s.claim_id) AS skillId');
SET @sql=REPLACE(@sql,N'c.skill_id AS skillId,c.skill_name AS name',N'COALESCE(c.skill_id,c.claim_id) AS skillId,c.skill_name AS name');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @name sysname,@sql nvarchar(max);
DECLARE projections CURSOR LOCAL FAST_FORWARD FOR SELECT name FROM sys.procedures
 WHERE name IN ('ReadPersonalPortfolioPage','ReadOwnSkillClaims','ReadAssignedSkillReviews','ReadSkillReviewWorkbench') AND schema_id=SCHEMA_ID('dbo');
OPEN projections;
FETCH NEXT FROM projections INTO @name;
WHILE @@FETCH_STATUS=0 BEGIN
 SET @sql=OBJECT_DEFINITION(OBJECT_ID('dbo.'+@name));
 IF @sql IS NULL OR CHARINDEX(N'skill_id AS skillId',@sql)=0 THROW 51000,'Unexpected skill read projection.',1;
 SET @sql=REPLACE(@sql,N'c.skill_id AS skillId',N'COALESCE(c.skill_id,c.claim_id) AS skillId,c.unlisted_type AS unlistedType,c.unlisted_vendor AS unlistedVendor');
 SET @sql=REPLACE(@sql,N',skill_id AS skillId,skill_name',N',COALESCE(c.skill_id,c.claim_id) AS skillId,c.unlisted_type AS unlistedType,c.unlisted_vendor AS unlistedVendor,skill_name');
 SET @sql=REPLACE(@sql,N'sc.skill_id AS id,sc.skill_name',N'COALESCE(sc.skill_id,sc.claim_id) AS id,sc.skill_name');
 IF CHARINDEX(N'COALESCE(c.skill_id,c.claim_id) AS skillId',@sql)=0 THROW 51000,'Missing claim identity projection.',1;
 SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
 EXEC sys.sp_executesql @sql;
 FETCH NEXT FROM projections INTO @name;
END;
CLOSE projections;
DEALLOCATE projections;
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID('dbo.CertificationWorkspace'));
IF CHARINDEX(N'sc.skill_id AS id,sc.skill_name',@sql)>0 BEGIN
 SET @sql=REPLACE(@sql,N'sc.skill_id AS id,sc.skill_name',N'COALESCE(sc.skill_id,sc.claim_id) AS id,sc.skill_name');
 SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
 EXEC sys.sp_executesql @sql;
END;
GO
