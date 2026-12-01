CREATE TABLE dbo.DomainExperienceTerm (
 account_id uniqueidentifier NOT NULL REFERENCES dbo.AccessWorkspace(account_id),
 id uniqueidentifier NOT NULL, kind varchar(10) NOT NULL CHECK(kind IN('DOMAIN','INDUSTRY')),
 name nvarchar(100) NOT NULL, CONSTRAINT PK_DomainExperienceTerm PRIMARY KEY(account_id,id),
 CONSTRAINT UQ_DomainExperienceTerm UNIQUE(account_id,kind,name)
);
CREATE TABLE dbo.DomainExperienceRequest (
 account_id uniqueidentifier NOT NULL, id uniqueidentifier NOT NULL, person_id uniqueidentifier NOT NULL,
 kind varchar(10) NOT NULL CHECK(kind IN('DOMAIN','INDUSTRY')), name nvarchar(100) NOT NULL, reason nvarchar(500) NOT NULL,
 target_id uniqueidentifier NULL, previous_name nvarchar(100) NULL,
 status varchar(20) NOT NULL CHECK(status IN('SUBMITTED','APPROVED','REJECTED')),
 revision int NOT NULL, updated_at datetime2 NOT NULL,
 CONSTRAINT PK_DomainExperienceRequest PRIMARY KEY(account_id,id),
 FOREIGN KEY(account_id,person_id) REFERENCES dbo.AccessPerson(account_id,person_id),
 FOREIGN KEY(account_id,target_id) REFERENCES dbo.DomainExperienceTerm(account_id,id)
);
CREATE TABLE dbo.DomainExperience (
 account_id uniqueidentifier NOT NULL, id uniqueidentifier NOT NULL, person_id uniqueidentifier NOT NULL,
 domain_id uniqueidentifier NOT NULL, industry_id uniqueidentifier NULL, start_on date NOT NULL, end_on date NULL,
 rank tinyint NOT NULL CHECK(rank BETWEEN 1 AND 4), summary nvarchar(1000) NOT NULL,
 reviewer_id uniqueidentifier NOT NULL, status varchar(20) NOT NULL CHECK(status IN('SUBMITTED','APPROVED','CHANGES_REQUESTED','REJECTED')),
 revision int NOT NULL, updated_at datetime2 NOT NULL, feedback nvarchar(500) NULL, approved nvarchar(max) NULL CHECK(approved IS NULL OR ISJSON(approved)=1),
 CONSTRAINT PK_DomainExperience PRIMARY KEY(account_id,id),
 FOREIGN KEY(account_id,person_id) REFERENCES dbo.AccessPerson(account_id,person_id),
 FOREIGN KEY(account_id,reviewer_id) REFERENCES dbo.AccessPerson(account_id,person_id),
 FOREIGN KEY(account_id,domain_id) REFERENCES dbo.DomainExperienceTerm(account_id,id),
 FOREIGN KEY(account_id,industry_id) REFERENCES dbo.DomainExperienceTerm(account_id,id),
 CHECK(end_on IS NULL OR end_on>=start_on)
);
CREATE INDEX IX_DomainExperience_Person ON dbo.DomainExperience(account_id,person_id,start_on);
CREATE INDEX IX_DomainExperience_Reviewer ON dbo.DomainExperience(account_id,reviewer_id,status,updated_at);
GO
CREATE OR ALTER FUNCTION dbo.DomainExperienceCanReview(
 @account uniqueidentifier,@actor uniqueidentifier,@person uniqueidentifier,@reviewer uniqueidentifier
) RETURNS bit AS
BEGIN
 IF @actor=@person OR @actor<>@reviewer OR dbo.AccessCan(@account,@actor,'profile.view',1)<>1 OR dbo.AccessCan(@account,@actor,'skill.verify',0)<>1
  OR dbo.AccessReportingValid(@account,@actor)<>1 OR dbo.AccessReportingValid(@account,@person)<>1 RETURN 0;
 IF NOT EXISTS(SELECT 1 FROM dbo.AccessOrgAssignment o JOIN dbo.AccessPerson p
  ON p.account_id=o.account_id AND p.person_id=o.person_id AND p.active=1
  WHERE o.account_id=@account AND o.person_id=@person AND o.manager_id=@actor) RETURN 0;
 RETURN 1;
END;
GO
CREATE OR ALTER PROCEDURE dbo.DomainExperienceWorkspace
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@operation varchar(20),@payload nvarchar(max)=N'{}'
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY
 BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace denied.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 THROW 51003,'Workspace access denied.',1;
 IF ISJSON(@payload)<>1 OR DATALENGTH(@payload)>10000 THROW 51000,'Invalid experience details.',1;
 DECLARE @today date=CONVERT(date,SYSUTCDATETIME()),@revision int,
  @canClaim bit=CASE WHEN dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)=1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)=1 THEN 1 ELSE 0 END,
  @id uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.id')),
  @expected int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.revision')),
  @status varchar(20)=JSON_VALUE(@payload,'$.status'),
  @requestedPage int=ISNULL(TRY_CONVERT(int,JSON_VALUE(@payload,'$.page')),1),
  @kind nvarchar(4000)=JSON_VALUE(@payload,'$.kind'),
  @name nvarchar(4000)=TRIM(JSON_VALUE(@payload,'$.name')),
  @reason nvarchar(4000)=TRIM(JSON_VALUE(@payload,'$.reason')),
  @feedback nvarchar(4000)=ISNULL(TRIM(JSON_VALUE(@payload,'$.feedback')),N''),
  @target uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.targetId')),
  @previous nvarchar(100),@action varchar(80),@before nvarchar(max),@after nvarchar(max);
 IF @requestedPage NOT BETWEEN 1 AND 10000 THROW 51000,'Invalid page.',1;
 IF @operation IN('SUBMIT','DECIDE','REQUEST','CATALOGUE_SAVE','CATALOGUE_DECIDE')
  SELECT @revision=revision FROM dbo.AccessWorkspace WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id;
 IF @operation='OWN' BEGIN
  IF dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Experience access denied.',1;
  SELECT (SELECT @canClaim AS canClaim,
   JSON_QUERY((SELECT id,kind,name FROM dbo.DomainExperienceTerm WHERE account_id=@account_id ORDER BY kind,name FOR JSON PATH)) AS terms,
   JSON_QUERY((SELECT e.id,e.domain_id AS domainId,e.industry_id AS industryId,d.name AS domain,i.name AS industry,e.start_on AS startOn,e.end_on AS endOn,e.rank,e.summary,e.status,e.revision,e.feedback,
    CONVERT(bit,CASE WHEN e.status='SUBMITTED' AND EXISTS(SELECT 1 FROM dbo.AccessOrgAssignment o
     WHERE o.account_id=e.account_id AND o.person_id=e.person_id AND o.manager_id<>e.reviewer_id
      AND dbo.DomainExperienceCanReview(e.account_id,o.manager_id,e.person_id,o.manager_id)=1) THEN 1 ELSE 0 END) AS canReroute,
    JSON_QUERY(e.approved) AS approved FROM dbo.DomainExperience e
    JOIN dbo.DomainExperienceTerm d ON d.account_id=e.account_id AND d.id=e.domain_id
    LEFT JOIN dbo.DomainExperienceTerm i ON i.account_id=e.account_id AND i.id=e.industry_id
    WHERE e.account_id=@account_id AND e.person_id=@actor_id ORDER BY e.start_on DESC,e.id FOR JSON PATH)) AS entries,
   JSON_QUERY((SELECT id,kind,name,previous_name AS previousName,status FROM dbo.DomainExperienceRequest WHERE account_id=@account_id AND person_id=@actor_id ORDER BY updated_at DESC,id FOR JSON PATH)) AS requests
   FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 END ELSE IF @operation='QUEUE' BEGIN
  IF dbo.AccessCan(@account_id,@actor_id,'skill.verify',0)<>1 THROW 51003,'Review access denied.',1;
  SELECT e.id,p.display_name AS employee,d.name AS domain,i.name AS industry,e.start_on AS startOn,e.end_on AS endOn,e.rank,e.summary,e.status,e.revision,e.updated_at
   INTO #queue FROM dbo.DomainExperience e JOIN dbo.AccessPerson p ON p.account_id=e.account_id AND p.person_id=e.person_id
   JOIN dbo.DomainExperienceTerm d ON d.account_id=e.account_id AND d.id=e.domain_id
   LEFT JOIN dbo.DomainExperienceTerm i ON i.account_id=e.account_id AND i.id=e.industry_id
   WHERE e.account_id=@account_id AND e.reviewer_id=@actor_id AND e.status='SUBMITTED'
    AND dbo.DomainExperienceCanReview(@account_id,@actor_id,e.person_id,e.reviewer_id)=1;
  SELECT (SELECT (SELECT COUNT(*) FROM #queue) AS total,
   JSON_QUERY((SELECT id,employee,domain,industry,startOn,endOn,rank,summary,status,revision FROM #queue ORDER BY updated_at,id OFFSET (@requestedPage-1)*25 ROWS FETCH NEXT 25 ROWS ONLY FOR JSON PATH)) AS entries
   FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 END ELSE IF @operation='SUBMIT' BEGIN
  IF @canClaim<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Experience submission denied.',1;
  DECLARE @domain uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.domainId')),
   @industry uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.industryId')),
   @start date=TRY_CONVERT(date,JSON_VALUE(@payload,'$.startOn'),23),
   @end date=TRY_CONVERT(date,JSON_VALUE(@payload,'$.endOn'),23),
   @rank int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.rank')),
   @summary nvarchar(4000)=JSON_VALUE(@payload,'$.summary'),@manager uniqueidentifier;
  IF @start IS NULL OR @start>@today OR (JSON_VALUE(@payload,'$.endOn') IS NOT NULL AND @end IS NULL) OR @end>@today OR @end<@start OR @rank IS NULL OR @rank NOT BETWEEN 1 AND 4 OR @summary IS NULL OR DATALENGTH(@summary)>2000
   THROW 51000,'Choose valid dates, proficiency and experience details.',1;
  IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND id=@domain AND kind='DOMAIN')
   OR (JSON_VALUE(@payload,'$.industryId') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND id=@industry AND kind='INDUSTRY'))
   THROW 51000,'Choose terms from the current catalogue.',1;
  SELECT @manager=manager_id FROM dbo.AccessOrgAssignment WHERE account_id=@account_id AND person_id=@actor_id;
  IF @manager IS NULL OR dbo.DomainExperienceCanReview(@account_id,@manager,@actor_id,@manager)<>1
   THROW 51000,'Set up an eligible current N+1 before submitting experience.',1;
  IF @id IS NULL BEGIN
   SET @id=NEWID();
   INSERT dbo.DomainExperience(account_id,id,person_id,domain_id,industry_id,start_on,end_on,rank,summary,reviewer_id,status,revision,updated_at)
    VALUES(@account_id,@id,@actor_id,@domain,@industry,@start,@end,@rank,@summary,@manager,'SUBMITTED',1,SYSUTCDATETIME());
  END ELSE BEGIN
   SELECT @before=(SELECT * FROM dbo.DomainExperience WHERE account_id=@account_id AND id=@id AND person_id=@actor_id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   UPDATE dbo.DomainExperience SET domain_id=@domain,industry_id=@industry,start_on=@start,end_on=@end,rank=@rank,summary=@summary,reviewer_id=@manager,status='SUBMITTED',
    revision=revision+1,updated_at=SYSUTCDATETIME(),feedback=NULL
    WHERE account_id=@account_id AND id=@id AND person_id=@actor_id AND revision=@expected
     AND (status<>'SUBMITTED' OR reviewer_id<>@manager);
   IF @@ROWCOUNT<>1 THROW 51009,'Experience changed or is awaiting its current reviewer.',1;
  END;
  SET @action='domain-experience.submitted';
 END ELSE IF @operation='DECIDE' BEGIN
  IF @status IS NULL OR @status NOT IN('APPROVED','CHANGES_REQUESTED','REJECTED') OR DATALENGTH(@feedback)>1000
   THROW 51000,'Choose a decision and valid feedback.',1;
  IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperience e WHERE e.account_id=@account_id AND e.id=@id AND e.status='SUBMITTED'
   AND dbo.DomainExperienceCanReview(@account_id,@actor_id,e.person_id,e.reviewer_id)=1)
   THROW 51003,'Experience is outside your current review assignments.',1;
  SELECT @before=(SELECT * FROM dbo.DomainExperience WHERE account_id=@account_id AND id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  UPDATE e SET status=@status,revision=revision+1,updated_at=SYSUTCDATETIME(),feedback=NULLIF(@feedback,N''),
   approved=CASE WHEN @status='APPROVED' THEN (SELECT e.domain_id AS domainId,e.industry_id AS industryId,e.start_on AS startOn,e.end_on AS endOn,e.rank FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) ELSE e.approved END
   FROM dbo.DomainExperience e WHERE e.account_id=@account_id AND e.id=@id AND e.revision=@expected;
  IF @@ROWCOUNT<>1 THROW 51009,'Experience changed. Refresh the review.',1;
  SET @action='domain-experience.'+LOWER(@status);
 END ELSE IF @operation='REQUEST' BEGIN
  IF @canClaim<>1 THROW 51003,'Catalogue request access denied.',1;
  IF @kind IS NULL OR @kind NOT IN('DOMAIN','INDUSTRY') OR NULLIF(@name,N'') IS NULL OR DATALENGTH(@name)>200 OR NULLIF(@reason,N'') IS NULL OR DATALENGTH(@reason)>1000
   THROW 51000,'Choose a catalogue type and enter a name and reason.',1;
  IF JSON_VALUE(@payload,'$.targetId') IS NOT NULL BEGIN
   SELECT @previous=name FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND kind=@kind AND id=@target;
   IF @previous IS NULL THROW 51000,'Choose an existing term in this catalogue.',1;
  END;
  IF EXISTS(SELECT 1 FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND kind=@kind AND name=@name)
   OR EXISTS(SELECT 1 FROM dbo.DomainExperienceRequest WHERE account_id=@account_id AND kind=@kind AND name=@name AND status='SUBMITTED')
   THROW 51009,'This term already exists or is awaiting catalogue review.',1;
  SET @id=NEWID();
  INSERT dbo.DomainExperienceRequest(account_id,id,person_id,kind,name,reason,target_id,previous_name,status,revision,updated_at)
   VALUES(@account_id,@id,@actor_id,@kind,@name,@reason,@target,@previous,'SUBMITTED',1,SYSUTCDATETIME());
  SET @action='domain-catalogue.requested';
 END ELSE IF @operation IN('CATALOGUE','CATALOGUE_SAVE','CATALOGUE_DECIDE') BEGIN
  IF dbo.AccessCan(@account_id,@actor_id,'skill.catalogue.manage',0)<>1 THROW 51003,'Catalogue management access denied.',1;
  DECLARE @canDecide bit=ISNULL(TRY_CONVERT(bit,JSON_VALUE(dbo.BusinessProjection(@account_id,@actor_id),'$.approve')),0);
  IF @operation='CATALOGUE_DECIDE' AND @canDecide<>1 THROW 51003,'Catalogue review access denied.',1;
  IF @operation='CATALOGUE' BEGIN
   SELECT (SELECT @canDecide AS canDecide,JSON_QUERY((SELECT id,kind,name FROM dbo.DomainExperienceTerm WHERE account_id=@account_id ORDER BY kind,name FOR JSON PATH)) AS terms,
    JSON_QUERY((SELECT r.id,r.kind,r.name,r.previous_name AS previousName,r.reason,r.revision,p.display_name AS employee FROM dbo.DomainExperienceRequest r
     JOIN dbo.AccessPerson p ON p.account_id=r.account_id AND p.person_id=r.person_id
     WHERE r.account_id=@account_id AND r.status='SUBMITTED' AND @canDecide=1 ORDER BY r.updated_at,r.id FOR JSON PATH)) AS requests
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
  END ELSE IF @operation='CATALOGUE_SAVE' BEGIN
   IF @kind IS NULL OR @kind NOT IN('DOMAIN','INDUSTRY') OR NULLIF(@name,N'') IS NULL OR DATALENGTH(@name)>200
    THROW 51000,'Choose a catalogue type and enter a name.',1;
   SET @id=NEWID();
   INSERT dbo.DomainExperienceTerm VALUES(@account_id,@id,@kind,@name);
   SET @action='domain-catalogue.created';
  END ELSE BEGIN
   IF @status IS NULL OR @status NOT IN('APPROVED','REJECTED') THROW 51000,'Choose a catalogue decision.',1;
   SELECT @kind=kind,@name=name,@target=target_id,@previous=previous_name,@reason=reason
    FROM dbo.DomainExperienceRequest WHERE account_id=@account_id AND id=@id AND revision=@expected AND status='SUBMITTED';
   IF @kind IS NULL THROW 51009,'Catalogue request changed. Refresh it.',1;
   IF @status='APPROVED' BEGIN
    IF @target IS NULL BEGIN
     IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND kind=@kind AND name=@name)
      INSERT dbo.DomainExperienceTerm VALUES(@account_id,NEWID(),@kind,@name);
    END ELSE BEGIN
     UPDATE dbo.DomainExperienceTerm SET name=@name WHERE account_id=@account_id AND id=@target AND kind=@kind AND name=@previous;
     IF @@ROWCOUNT<>1 THROW 51009,'The catalogue term changed. Request a fresh amendment.',1;
    END;
   END;
   UPDATE dbo.DomainExperienceRequest SET status=@status,revision=revision+1,updated_at=SYSUTCDATETIME()
    WHERE account_id=@account_id AND id=@id;
   SET @action='domain-catalogue.'+LOWER(@status);
  END;
 END ELSE THROW 51000,'Unsupported experience operation.',1;
 IF @action IS NOT NULL BEGIN
  IF @operation IN('SUBMIT','DECIDE')
   SELECT @after=(SELECT * FROM dbo.DomainExperience WHERE account_id=@account_id AND id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  ELSE SET @after=(SELECT @kind AS kind,@name AS name,@status AS status,@reason AS reason,@target AS targetId,@previous AS previousName FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  UPDATE dbo.AccessWorkspace SET revision=@revision+1 WHERE account_id=@account_id;
  INSERT dbo.AccessAudit(account_id,revision,actor_id,target_id,action,occurred_at,before_json,after_json)
   VALUES(@account_id,@revision+1,@actor_id,@id,@action,SYSUTCDATETIME(),@before,@after);
  SELECT (SELECT @id AS id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 END;
 COMMIT;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
  THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.DomainExperienceWorkspace TO [skill_management_runtime];
GO
CREATE OR ALTER PROCEDURE dbo.BusinessDomainExperience
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace denied.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.BusinessHasAccess(@account_id,@actor_id)<>1
  THROW 51003,'Business access denied.',1;
 DECLARE @revision int;
 SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 DECLARE @scope uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.scopeId')),
  @hierarchy uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.hierarchyId')),@hierarchyKind varchar(20),
  @domain nvarchar(100)=JSON_VALUE(@payload,'$.domain'),@industry nvarchar(100)=JSON_VALUE(@payload,'$.industry'),
  @employee nvarchar(100)=JSON_VALUE(@payload,'$.employee'),@vendor nvarchar(100)=JSON_VALUE(@payload,'$.vendor'),
  @skill nvarchar(100)=JSON_VALUE(@payload,'$.skill'),@certificate nvarchar(100)=JSON_VALUE(@payload,'$.certificate'),
  @skillType varchar(12)=JSON_VALUE(@payload,'$.skillType'),@sort varchar(20)=JSON_VALUE(@payload,'$.sort'),
  @rank int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.minRank')),@months int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.minMonths')),
  @recent int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.withinMonths')),
  @page int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.page')),@today date=CONVERT(date,SYSUTCDATETIME());
 IF (JSON_VALUE(@payload,'$.scopeId') IS NOT NULL AND @scope IS NULL)
  OR (@scope IS NOT NULL AND dbo.BusinessResponsibilityUsable(@account_id,@actor_id,@scope)<>1)
  THROW 51003,'Selected scope unavailable.',1;
 IF JSON_VALUE(@payload,'$.hierarchyId') IS NOT NULL BEGIN
  SELECT @hierarchyKind=kind FROM dbo.BusinessHierarchy(@account_id,@actor_id) WHERE id=@hierarchy;
  IF @hierarchyKind IS NULL THROW 51003,'Selected hierarchy unavailable.',1;
 END;
 IF @page IS NULL OR @page NOT BETWEEN 1 AND 10000 OR @sort NOT IN('experience','level','recent','employee')
  THROW 51000,'Invalid experience filters.',1;
 SELECT p.person_id,p.display_name,p.employee_code INTO #visible
  FROM dbo.BusinessVisiblePeople(@account_id,@actor_id,@scope) v
  JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=v.person_id AND p.active=1
  WHERE (@hierarchy IS NULL OR EXISTS(SELECT 1 FROM dbo.BusinessScopePeople(@account_id,@hierarchyKind,@hierarchy) h WHERE h.person_id=p.person_id))
   AND (ISNULL(@employee,N'')=N'' OR CHARINDEX(@employee,p.display_name)>0 OR CHARINDEX(@employee,p.employee_code)>0)
   AND ((ISNULL(@vendor,N'')=N'' AND ISNULL(@skill,N'')=N'' AND ISNULL(@skillType,'')='')
    OR EXISTS (SELECT 1 FROM dbo.SkillClaimDraft c JOIN dbo.SkillCatalogue s ON s.account_id=c.account_id AND s.skill_id=c.skill_id
     WHERE c.account_id=@account_id AND c.person_id=p.person_id AND c.status='APPROVED'
      AND (ISNULL(@skill,N'')=N'' OR CHARINDEX(@skill,c.skill_name)>0)
      AND (ISNULL(@vendor,N'')=N'' OR CHARINDEX(@vendor,s.vendor)>0)
      AND (ISNULL(@skillType,'')='' OR s.skill_type=@skillType)))
   AND (ISNULL(@certificate,N'')=N'' OR EXISTS(SELECT 1 FROM dbo.CurrentCertificationRecord c
    WHERE c.account_id=@account_id AND c.person_id=p.person_id AND c.status='APPROVED'
     AND c.issue_date<=@today AND (c.expiry_date IS NULL OR c.expiry_date>=@today)
     AND dbo.BusinessIssuerDenied(@account_id,@actor_id,p.person_id,c.provider)=0
     AND CHARINDEX(@certificate,c.certification_name)>0));

 ;WITH periods AS (
  SELECT e.id,e.person_id,d.id AS domain_id,d.name AS domain,i.name AS industry,
   TRY_CONVERT(tinyint,JSON_VALUE(e.approved,'$.rank')) AS rank,
   DATEDIFF(month,'19000101',TRY_CONVERT(date,JSON_VALUE(e.approved,'$.startOn'))) AS first_month,
   DATEDIFF(month,'19000101',ISNULL(TRY_CONVERT(date,JSON_VALUE(e.approved,'$.endOn')),@today)) AS last_month,
   ISNULL(TRY_CONVERT(date,JSON_VALUE(e.approved,'$.endOn')),@today) AS last_on
  FROM dbo.DomainExperience e JOIN #visible p ON p.person_id=e.person_id
  JOIN dbo.DomainExperienceTerm d ON d.account_id=e.account_id AND d.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.approved,'$.domainId'))
  LEFT JOIN dbo.DomainExperienceTerm i ON i.account_id=e.account_id AND i.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.approved,'$.industryId'))
  WHERE e.account_id=@account_id AND e.approved IS NOT NULL
   AND (ISNULL(@domain,N'')=N'' OR CHARINDEX(@domain,d.name)>0)
   AND (ISNULL(@industry,N'')=N'' OR CHARINDEX(@industry,i.name)>0)
 ), boundaries AS (
  SELECT *,MAX(last_month) OVER(PARTITION BY person_id,domain_id ORDER BY first_month,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior_end
  FROM periods
 ), islands AS (
  SELECT *,SUM(CASE WHEN first_month>ISNULL(prior_end+1,-2147483647) THEN 1 ELSE 0 END)
   OVER(PARTITION BY person_id,domain_id ORDER BY first_month,id ROWS UNBOUNDED PRECEDING) AS island
  FROM boundaries
 ), intervals AS (
  SELECT person_id,domain_id,domain,MAX(rank) AS rank,MAX(last_on) AS last_on,MAX(last_month)-MIN(first_month)+1 AS months
  FROM islands GROUP BY person_id,domain_id,domain,island
 )
 SELECT p.display_name AS employee,p.employee_code AS employeeCode,x.domain,x.domain_id AS domainId,
  MAX(x.rank) AS rank,MAX(x.last_on) AS latestOn,SUM(x.months) AS months,p.person_id
 INTO #results FROM intervals x JOIN #visible p ON p.person_id=x.person_id
 GROUP BY p.person_id,p.display_name,p.employee_code,x.domain_id,x.domain
 HAVING MAX(x.rank)>=ISNULL(@rank,1) AND SUM(x.months)>=ISNULL(@months,0)
  AND (@recent IS NULL OR MAX(x.last_on)>=DATEADD(month,-@recent,@today));
 SELECT (SELECT @revision AS revision,SYSUTCDATETIME() AS asOf,
  JSON_QUERY(JSON_QUERY(dbo.BusinessProjection(@account_id,@actor_id),'$.scopes')) AS scopes,
  (SELECT COUNT(*) FROM #results) AS total,@page AS page,25 AS pageSize,
  JSON_QUERY((SELECT r.employee,r.employeeCode,r.domain,r.rank,r.latestOn,r.months,
   JSON_QUERY((SELECT DISTINCT i.name FROM dbo.DomainExperience e JOIN dbo.DomainExperienceTerm i
    ON i.account_id=e.account_id AND i.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.approved,'$.industryId'))
    WHERE e.account_id=@account_id AND e.person_id=r.person_id AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(e.approved,'$.domainId'))=r.domainId
     AND (ISNULL(@industry,N'')=N'' OR CHARINDEX(@industry,i.name)>0) ORDER BY i.name FOR JSON PATH)) AS industries
   FROM #results r ORDER BY CASE WHEN @sort='experience' THEN r.months END DESC,CASE WHEN @sort='level' THEN r.rank END DESC,
    CASE WHEN @sort='recent' THEN r.latestOn END DESC,r.employee,r.domain,r.person_id
    OFFSET (@page-1)*25 ROWS FETCH NEXT 25 ROWS ONLY FOR JSON PATH)) AS rows
  FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 COMMIT; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK; SET TRANSACTION ISOLATION LEVEL READ COMMITTED; THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.BusinessDomainExperience TO [skill_management_runtime];
GO
