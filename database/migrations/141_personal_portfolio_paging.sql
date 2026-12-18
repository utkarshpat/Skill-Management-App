-- Page personal portfolio records after filtering, and return complete aggregate facets.
CREATE OR ALTER PROCEDURE dbo.ReadPersonalPortfolioPage
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@kind varchar(15),@payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF ISJSON(@payload)<>1 OR @kind NOT IN('SKILL','CERTIFICATION') THROW 51000,'Invalid portfolio filters.',1;
 DECLARE @page int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.page')),@size int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.size')),
 @search nvarchar(100)=ISNULL(JSON_VALUE(@payload,'$.search'),N''),@category nvarchar(80)=ISNULL(JSON_VALUE(@payload,'$.category'),N''),
 @status varchar(24)=ISNULL(JSON_VALUE(@payload,'$.status'),''),@chip varchar(12)=ISNULL(JSON_VALUE(@payload,'$.chip'),''),
 @rank int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.rank')),@validity varchar(20)=ISNULL(JSON_VALUE(@payload,'$.validity'),''),
 @group varchar(12)=ISNULL(JSON_VALUE(@payload,'$.group'),''),@id uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.id')),
 @today date=CONVERT(date,SYSUTCDATETIME());
 IF @page IS NULL OR @page NOT BETWEEN 1 AND 100000 OR @size IS NULL OR @size NOT BETWEEN 1 AND 25 OR @status NOT IN('','APPROVED','SUBMITTED','DRAFT','CHANGES_REQUESTED','REJECTED') OR @chip NOT IN('','action','attention','approved') OR @validity NOT IN('','Current','Expired','Expires soon','No expiry') OR @group NOT IN('','history','renewals','unlinked') THROW 51000,'Invalid portfolio filters.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace_revision int;
 SELECT @workspace_revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @workspace_revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Own portfolio access denied.',1;
 CREATE TABLE #portfolio(id uniqueidentifier PRIMARY KEY,updated_at datetime2 NOT NULL,category nvarchar(80),status varchar(24),rank int,search_text nvarchar(1000),validity varchar(20),history bit NOT NULL,unlinked bit NOT NULL);
 IF @kind='SKILL'
  INSERT #portfolio SELECT c.claim_id,c.updated_at,c.category,c.status,c.claimed_rank,CONCAT(c.skill_name,N' ',c.category,N' ',CASE WHEN c.claimed_rank=1 AND c.level_name=N'Foundation' THEN N'Beginner' ELSE c.level_name END),'',0,0 FROM dbo.SkillClaimDraft c WHERE c.account_id=@account_id AND c.person_id=@actor_id;
 ELSE
  INSERT #portfolio SELECT c.id,c.updated_at,c.category,c.status,NULL,CONCAT(c.certification_name,N' ',c.provider,N' ',c.category,N' ',c.credential_id),CASE WHEN c.expiry_date IS NULL THEN 'No expiry' WHEN c.expiry_date<@today THEN 'Expired' WHEN c.expiry_date<=DATEADD(day,90,@today) THEN 'Expires soon' ELSE 'Current' END,CONVERT(bit,CASE WHEN c.supersededById IS NULL THEN 0 ELSE 1 END),CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.SkillCertificationLink l WHERE l.account_id=c.account_id AND l.certification_id=c.id) THEN 0 ELSE 1 END) FROM dbo.CertificationPortfolio c WHERE c.account_id=@account_id AND c.person_id=@actor_id;
 DECLARE @summary nvarchar(max)=(SELECT COUNT(*) AS total,COUNT(CASE WHEN status='APPROVED' THEN 1 END) AS approved,COUNT(CASE WHEN status='SUBMITTED' THEN 1 END) AS pending,COUNT(CASE WHEN status='DRAFT' THEN 1 END) AS drafts,
 COUNT(CASE WHEN status IN('DRAFT','CHANGES_REQUESTED','REJECTED') OR status='APPROVED' AND validity IN('Expired','Expires soon') THEN 1 END) AS attention,
 COUNT(CASE WHEN status='APPROVED' AND validity='Expired' THEN 1 END) AS expired,COUNT(CASE WHEN status='APPROVED' AND validity='Expires soon' THEN 1 END) AS soon,
 COUNT(CASE WHEN unlinked=1 THEN 1 END) AS unlinked,(SELECT COUNT(*) FROM #portfolio WHERE history=1) AS history,
 JSON_QUERY((SELECT category AS name,COUNT(*) AS count FROM #portfolio WHERE history=0 GROUP BY category ORDER BY COUNT(*) DESC,category FOR JSON PATH)) AS categories,
 JSON_QUERY((SELECT DISTINCT rank AS rank FROM #portfolio WHERE rank IS NOT NULL ORDER BY rank FOR JSON PATH)) AS levels
 FROM #portfolio WHERE history=0 FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 SELECT id,updated_at INTO #matching FROM #portfolio WHERE (@id IS NULL OR id=@id) AND ((@group='history' AND history=1) OR (@group<>'history' AND history=0))
 AND (@group<>'renewals' OR status='APPROVED' AND validity IN('Expired','Expires soon')) AND (@group<>'unlinked' OR unlinked=1)
 AND (@search=N'' OR CHARINDEX(@search,search_text COLLATE Latin1_General_100_CI_AS)>0) AND (@category=N'' OR category=@category) AND (@status='' OR status=@status) AND (@rank IS NULL OR rank=@rank) AND (@validity='' OR validity=@validity)
 AND (@chip='' OR @chip='approved' AND status='APPROVED' OR @chip='action' AND status='SUBMITTED' OR @chip IN('action','attention') AND (status IN('DRAFT','CHANGES_REQUESTED','REJECTED') OR status='APPROVED' AND validity IN('Expired','Expires soon')));
 DECLARE @total int=(SELECT COUNT(*) FROM #matching);
 SET @page=CASE WHEN @page>CEILING(CONVERT(decimal(18,2),@total)/@size) THEN CASE WHEN @total=0 THEN 1 ELSE CEILING(CONVERT(decimal(18,2),@total)/@size) END ELSE @page END;
 SELECT id INTO #page FROM #matching ORDER BY updated_at DESC,id OFFSET ((@page-1)*@size) ROWS FETCH NEXT @size ROWS ONLY;
 SELECT @total AS total,@page AS page,@size AS pageSize,@workspace_revision AS snapshotRevision,@summary AS portfolioSummary,CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)=1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)=1 THEN 1 ELSE 0 END) AS canClaim;
 IF @kind='SKILL' BEGIN
 SELECT claim_id AS id,revision,(SELECT TOP(1) i.submission_id FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id WHERE i.account_id=@account_id AND i.kind='SKILL' AND i.record_id=c.claim_id AND i.needs_review=1 AND b.status IN('DRAFT','SUBMITTED') ORDER BY b.updated_at DESC,b.id) AS activeSubmissionId,(SELECT COUNT(*) FROM dbo.SkillCertificationLink l JOIN dbo.CertificationPortfolio cert ON cert.account_id=l.account_id AND cert.id=l.certification_id WHERE l.account_id=@account_id AND l.claim_id=c.claim_id AND cert.supersededById IS NULL) AS linkedCertifications,skill_id AS skillId,skill_name AS skillName,category,definition_revision AS definitionRevision,claimed_rank AS rank,level_name AS levelName,level_description AS levelDescription,experience_months AS experienceMonths,CONVERT(char(10),last_used_on,23) AS lastUsedOn,description,status,updated_at AS updatedAt,projects,evidence,feedback,reviewer_id AS reviewerId
 FROM dbo.SkillClaimDraft c JOIN #page p ON p.id=c.claim_id WHERE c.account_id=@account_id AND c.person_id=@actor_id ORDER BY c.updated_at DESC,c.claim_id;
 END ELSE BEGIN
  SELECT c.id,c.revision,CONVERT(bit,0) AS issuerApproval,(SELECT TOP(1) i.submission_id FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id WHERE i.account_id=c.account_id AND i.kind='CERTIFICATION' AND i.record_id=c.id AND i.needs_review=1 AND b.status IN('DRAFT','SUBMITTED') ORDER BY b.updated_at DESC,b.id) AS activeSubmissionId,JSON_QUERY((SELECT sc.skill_id AS id,sc.skill_name AS name FROM dbo.SkillCertificationLink l JOIN dbo.SkillClaimDraft sc ON sc.account_id=l.account_id AND sc.claim_id=l.claim_id WHERE l.account_id=c.account_id AND l.certification_id=c.id AND (c.person_id=@actor_id OR l.published=1 AND sc.status IN('SUBMITTED','APPROVED')) FOR JSON PATH)) AS relatedSkills,c.person_id AS personId,c.reviewer_id AS reviewerId,p.display_name AS name,p.employee_code AS employeeCode,
  CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.CertificationImageRecord i WHERE i.account_id=c.account_id AND i.certification_id=c.id AND i.active=1) THEN 1 ELSE 0 END AS bit) AS hasImage,
  c.certification_name AS certificationName,c.provider,c.category,CONVERT(varchar(10),c.issue_date,23) AS certificationDate,
  CONVERT(varchar(10),c.expiry_date,23) AS expiryDate,c.credential_id AS credentialId,c.credential_url AS credentialUrl,c.notes,c.status,c.feedback,c.renewed_from_id AS renewedFromId,c.supersededById,c.activeRenewalId,
  r.display_name AS reviewedBy,c.reviewed_at AS reviewedAt,c.submitted_at AS submittedAt
  FROM #page v JOIN dbo.CertificationPortfolio c ON c.account_id=@account_id AND c.id=v.id
  JOIN dbo.AccessPerson p ON p.account_id=c.account_id AND p.person_id=c.person_id
  LEFT JOIN dbo.AccessPerson r ON r.account_id=c.account_id AND r.person_id=c.reviewer_id AND c.reviewed_at IS NOT NULL
  ORDER BY c.updated_at DESC,c.id;
 END;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;THROW;END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ReadPersonalPortfolioPage TO [skill_management_runtime];
GO
