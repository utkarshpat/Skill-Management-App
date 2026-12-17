-- Retain the current authorization and filtering contracts. Apply only to the
-- expected procedure shapes and abort installation on schema drift.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessDashboard')),
 @check nvarchar(max)=N'dbo.BusinessIssuerDenied(@account_id,@actor_id,c.person_id,c.provider)=0',
 @anchor nvarchar(max)=N'SELECT c.id,c.person_id,c.certification_name AS name,c.provider AS issuer';
IF @sql IS NULL OR CHARINDEX(@check,@sql)=0 OR CHARINDEX(@anchor,@sql)=0
 OR CHARINDEX('CREATE INDEX IX_CertIdentity',@sql)=0 OR CHARINDEX('SERIALIZABLE',@sql)=0
 THROW 51000,'Unexpected dashboard definition.',1;
-- Under the same serializable transaction a missing deny stays missing.
-- Any deny, including all-issuer restrictions, invokes the canonical check.
SET @sql=REPLACE(@sql,@anchor,N'DECLARE @hasIssuerDeny bit=0;
 IF EXISTS(SELECT 1 FROM dbo.BusinessApprovalAssignment WITH(HOLDLOCK)
 WHERE account_id=@account_id AND person_id=@actor_id AND active=1 AND effect=''DENY'') SET @hasIssuerDeny=1;
 '+@anchor);
SET @sql=REPLACE(@sql,@check,N'(CASE WHEN @hasIssuerDeny=0 THEN 0 ELSE dbo.BusinessIssuerDenied(@account_id,@actor_id,c.person_id,c.provider) END)=0');
SET @sql=REPLACE(@sql,N'CREATE INDEX IX_CertIdentity',N'CREATE INDEX IX_CertPerson ON #certs(person_id,status) INCLUDE(issue_date,expiry_date);
 CREATE INDEX IX_SkillPerson ON #skills(person_id,status);
 CREATE INDEX IX_CertIdentity');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
-- Reuse the already filtered and approved periods for page industry labels.
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessDomainExperience')),CHAR(13),''),
 @start int,@finish int;
SET @start=CHARINDEX(N'SELECT DISTINCT i.name FROM dbo.DomainExperience e JOIN dbo.DomainExperienceTerm i',@sql);
SET @finish=CHARINDEX(N'FOR JSON PATH)) AS industries',@sql,@start);
IF @sql IS NULL OR @start=0 OR @finish<=@start OR CHARINDEX(N';WITH periods AS (',@sql)=0
 OR CHARINDEX(N'), boundaries AS (',@sql)=0 OR CHARINDEX(N'FROM periods',@sql)=0
 OR CHARINDEX(N'FROM dbo.DomainExperience e JOIN #visible',@sql)=0
 THROW 51000,'Unexpected domain analytics definition.',1;
SET @sql=STUFF(@sql,@start,@finish-@start,N'SELECT DISTINCT x.industry AS name FROM #periods x
    WHERE x.person_id=r.person_id AND x.domain_id=r.domainId AND x.industry IS NOT NULL ORDER BY x.industry ');
SET @sql=REPLACE(@sql,N';WITH periods AS (',N'CREATE UNIQUE CLUSTERED INDEX IX_Visible ON #visible(person_id);');
SET @sql=REPLACE(@sql,N'FROM dbo.DomainExperience e JOIN #visible',N'INTO #periods FROM dbo.DomainExperience e JOIN #visible');
SET @sql=REPLACE(@sql,N'), boundaries AS (',N';
 CREATE CLUSTERED INDEX IX_Periods ON #periods(person_id,domain_id,first_month,id);
 ;WITH boundaries AS (');
SET @sql=REPLACE(@sql,N'FROM periods',N'FROM #periods');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
-- Resolve each visible person's active placement once instead of expanding
-- the workspace for each possible hierarchy node. Match BusinessScopePeople's
-- department/team exclusivity and use the same account-bound visibility rules.
CREATE OR ALTER FUNCTION dbo.BusinessHierarchy(@account uniqueidentifier,@actor uniqueidentifier)
RETURNS TABLE AS RETURN (
 WITH departments AS (
  SELECT DISTINCT COALESCE(a.department_id,t.parent_id) AS department_id
  FROM dbo.BusinessVisiblePeople(@account,@actor,NULL) v
  JOIN dbo.AccessOrgAssignment a ON a.account_id=@account AND a.person_id=v.person_id
  JOIN dbo.AccessPerson p ON p.account_id=a.account_id AND p.person_id=a.person_id AND p.active=1
  LEFT JOIN dbo.AccessOrgNode t ON t.account_id=a.account_id AND t.node_id=a.team_id AND t.kind='TEAM' AND t.active=1
  WHERE a.team_id IS NULL OR a.department_id IS NULL
 ), visible_nodes AS (
  SELECT DISTINCT ids.id FROM departments d
  JOIN dbo.OrganizationClientPath(@account) path ON path.department_id=d.department_id
  CROSS APPLY (VALUES(path.department_id),(path.portfolio_id),(path.unit_id)) ids(id)
 )
 SELECT n.node_id AS id,n.kind,n.display_name AS name,n.parent_id AS parentId
 FROM visible_nodes v JOIN dbo.AccessOrgNode n ON n.account_id=@account AND n.node_id=v.id
 WHERE n.kind IN('DELIVERY_UNIT','PORTFOLIO','DEPARTMENT') AND dbo.BusinessScopeValid(@account,n.kind,n.node_id)=1
);
GO
