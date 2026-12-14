-- Bind directory-verified identities in the employee workbook transaction.
CREATE OR ALTER PROCEDURE dbo.ExcelEmployeeBulkData
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@kind varchar(20),
 @operation varchar(12),@payload nvarchar(max)=N'{}',@revision int=NULL,@identity_tenant uniqueidentifier=NULL
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 BEGIN TRY
 BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
   SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id)
   THROW 51003,'Workspace denied.',1;
 IF @kind IS NULL OR @kind<>'employees' OR @operation IS NULL OR @operation NOT IN('ACCESS','PREVIEW','IMPORT')
   OR @payload IS NULL OR ISJSON(@payload)<>1 OR DATALENGTH(@payload)>4000000
   THROW 51000,'Invalid employee workbook request.',1;
 DECLARE @current int,@allowed bit,@workspace_tenant uniqueidentifier;
 SELECT @current=w.revision,@workspace_tenant=a.entra_tenant_id FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
 SET @allowed=CASE WHEN @current IS NOT NULL AND dbo.AccessCan(@account_id,@actor_id,'profile.view',1)=1
   AND dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)=1
   AND dbo.AccessCan(@account_id,@actor_id,'users.manage',0)=1
   AND dbo.AccessCan(@account_id,@actor_id,'audit.view',0)=1 THEN 1 ELSE 0 END;
 IF @operation='ACCESS' BEGIN
   SELECT (SELECT @allowed AS canImport FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
   COMMIT; RETURN;
 END;
 IF @allowed=0 THROW 51003,'Employee import requires administration access.',1;
 IF @operation='IMPORT' AND (@revision IS NULL OR @revision<>@current)
   THROW 51009,'Workspace changed. Preview the workbook again.',1;

 SELECT row_num,NEWID() AS id,TRIM(employee) AS employee,TRIM(name) AS name,
   object_id AS supplied_object_id,TRY_CONVERT(uniqueidentifier,object_id) AS object_id,
   NULLIF(LOWER(TRIM(work_email)),N'') AS work_email,NULLIF(TRIM(work_location),N'') AS work_location,
   NULLIF(TRIM(job_title),N'') AS job_title,NULLIF(TRIM(grade),N'') AS grade,
   NULLIF(TRIM(primary_skill),N'') AS primary_skill,NULLIF(TRIM(delivery_unit),N'') AS delivery_unit,
   NULLIF(TRIM(portfolio),N'') AS portfolio,NULLIF(TRIM(client),N'') AS client,
   NULLIF(TRIM(project),N'') AS project,NULLIF(TRIM(manager_code),N'') AS manager_code,
   CAST(NULL AS uniqueidentifier) AS skill_id,CAST(NULL AS uniqueidentifier) AS department_id,
   CAST(NULL AS uniqueidentifier) AS team_id,CAST(NULL AS uniqueidentifier) AS manager_id
 INTO #employees
 FROM OPENJSON(@payload,'$.rows') WITH (
   row_num int '$.row', employee nvarchar(max) '$.employee', name nvarchar(max) '$.name',
   work_email nvarchar(max) '$.workEmail', object_id nvarchar(max) '$.objectId', work_location nvarchar(max) '$.workLocation',
   job_title nvarchar(max) '$.jobTitle', grade nvarchar(max) '$.grade', primary_skill nvarchar(max) '$.primarySkill',
   delivery_unit nvarchar(max) '$.deliveryUnit', portfolio nvarchar(max) '$.portfolio', client nvarchar(max) '$.client',
   project nvarchar(max) '$.project', manager_code nvarchar(max) '$.manager');
 DECLARE @count int=@@ROWCOUNT,@badRow int,@error nvarchar(2048),@examples nvarchar(max);
 IF @count NOT BETWEEN 1 AND 1000 OR (SELECT COUNT(DISTINCT row_num) FROM #employees)<>@count
   THROW 51000,'Enter 1 to 1,000 distinct employee rows.',1;
 SELECT TOP (1) @badRow=row_num FROM #employees WHERE row_num<2 OR employee IS NULL OR employee=N'' OR name IS NULL OR name=N''
   OR DATALENGTH(employee)>80 OR DATALENGTH(name)>200 OR DATALENGTH(work_email)>508
   OR (work_email IS NOT NULL AND (work_email NOT LIKE N'%_@_%._%' OR work_email LIKE N'% %' OR work_email LIKE N'%@%@%'))
   OR DATALENGTH(work_location)>200 OR DATALENGTH(job_title)>200 OR DATALENGTH(grade)>80
   OR DATALENGTH(primary_skill)>200 OR DATALENGTH(delivery_unit)>200 OR DATALENGTH(portfolio)>200
   OR DATALENGTH(client)>200 OR DATALENGTH(project)>200 OR DATALENGTH(manager_code)>80
 ORDER BY row_num;
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': check the employee code, name and profile fields.'); THROW 51000,@error,1;
 END;
 SELECT TOP (1) @badRow=e.row_num FROM #employees e WHERE
   EXISTS(SELECT 1 FROM #employees duplicate WHERE duplicate.row_num<e.row_num
     AND (duplicate.employee=e.employee OR duplicate.work_email=e.work_email))
   OR EXISTS(SELECT 1 FROM dbo.AccessPerson p WHERE p.account_id=@account_id
     AND (p.employee_code=e.employee OR p.work_email=e.work_email))
 ORDER BY e.row_num;
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': employee code or work email already exists.'); THROW 51000,@error,1;
 END;
 IF EXISTS(SELECT 1 FROM #employees WHERE supplied_object_id IS NOT NULL) BEGIN
   IF @identity_tenant IS NULL OR @workspace_tenant IS NULL OR @identity_tenant<>@workspace_tenant
     THROW 51003,'Directory identity is outside the workspace tenant.',1;
   SELECT TOP (1) @badRow=e.row_num FROM #employees e
   WHERE e.supplied_object_id IS NOT NULL AND (
     DATALENGTH(e.supplied_object_id)<>72 OR e.object_id IS NULL OR e.work_email IS NULL
     OR e.object_id='00000000-0000-0000-0000-000000000000'
     OR EXISTS(SELECT 1 FROM #employees d WHERE d.row_num<e.row_num AND d.object_id=e.object_id)
     OR EXISTS(SELECT 1 FROM dbo.AccessPerson p WITH(UPDLOCK,HOLDLOCK)
       WHERE p.account_id=@account_id AND p.entra_object_id=e.object_id))
   ORDER BY e.row_num;
   IF @badRow IS NOT NULL BEGIN
     SET @error=CONCAT(N'Employees, row ',@badRow,N': Entra Object ID is invalid, duplicated or already linked.');
     THROW 51000,@error,1;
   END;
 END;
 UPDATE e SET skill_id=s.skill_id,department_id=d.node_id,team_id=t.node_id,manager_id=COALESCE(batch.id,m.person_id)
 FROM #employees e
 LEFT JOIN dbo.SkillCatalogue s ON s.account_id=@account_id AND s.status='PUBLISHED' AND s.display_name=e.primary_skill COLLATE Latin1_General_100_CI_AS
 LEFT JOIN dbo.AccessOrgNode u ON u.account_id=@account_id AND u.active=1 AND u.kind='DELIVERY_UNIT'
   AND u.parent_id IS NULL AND u.display_name=e.delivery_unit
 LEFT JOIN dbo.AccessOrgNode p ON p.account_id=@account_id AND p.active=1 AND p.kind='PORTFOLIO'
   AND p.parent_id=u.node_id AND p.display_name=e.portfolio
 LEFT JOIN dbo.AccessOrgNode d ON d.account_id=@account_id AND d.active=1 AND d.kind='DEPARTMENT'
   AND d.parent_id=p.node_id AND d.display_name=e.client
 LEFT JOIN dbo.AccessOrgNode t ON t.account_id=@account_id AND t.active=1 AND t.kind='TEAM'
   AND t.parent_id=d.node_id AND t.display_name=e.project
 LEFT JOIN #employees batch ON batch.employee=e.manager_code
 LEFT JOIN dbo.AccessPerson m ON m.account_id=@account_id AND m.active=1 AND m.employee_code=e.manager_code;
 SELECT TOP (1) @badRow=e.row_num,
   @error=CASE
     WHEN e.primary_skill IS NOT NULL AND e.skill_id IS NULL THEN N'Primary Skill must match a published catalogue skill.'
     WHEN e.manager_code IS NOT NULL AND e.manager_id IS NULL THEN N'Manager Employee Code must match an active employee or a row in this workbook.'
     ELSE N'Enter an existing active Delivery Unit, Portfolio and Account/Client, with an optional Project in that account.'
   END
 FROM #employees e WHERE (e.primary_skill IS NOT NULL AND e.skill_id IS NULL)
   OR (e.manager_code IS NOT NULL AND e.manager_id IS NULL)
   OR ((e.delivery_unit IS NOT NULL OR e.portfolio IS NOT NULL OR e.client IS NOT NULL OR e.project IS NOT NULL)
      AND (e.department_id IS NULL OR (e.project IS NOT NULL AND e.team_id IS NULL)))
 ORDER BY e.row_num;
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': ',@error); THROW 51000,@error,1;
 END;

 -- Validate the proposed reporting chain, including managers newly imported in the same workbook.
 CREATE TABLE #reporting_edges(person_id uniqueidentifier NOT NULL PRIMARY KEY,manager_id uniqueidentifier NULL);
 INSERT #reporting_edges SELECT id,manager_id FROM #employees;
 INSERT #reporting_edges
   SELECT p.person_id,a.manager_id FROM dbo.AccessPerson p
   LEFT JOIN dbo.AccessOrgAssignment a ON a.account_id=p.account_id AND a.person_id=p.person_id
   WHERE p.account_id=@account_id AND p.active=1;
 ;WITH reporting AS (
   SELECT row_num,id AS person_id,manager_id,0 AS depth FROM #employees WHERE manager_id IS NOT NULL
   UNION ALL
   SELECT r.row_num,e.person_id,e.manager_id,r.depth+1 FROM reporting r
   JOIN #reporting_edges e ON e.person_id=r.manager_id WHERE r.depth<201
 )
 SELECT @badRow=MIN(r.row_num) FROM reporting r WHERE r.depth=201
   OR (r.manager_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM #reporting_edges e WHERE e.person_id=r.manager_id))
 OPTION (MAXRECURSION 202);
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': reporting line is circular, inactive or invalid.'); THROW 51000,@error,1;
 END;
 IF @operation='PREVIEW'
   SELECT @examples=(SELECT TOP (20) e.row_num AS row,N'Employees' AS section,
     CONCAT_WS(N' '+NCHAR(183)+N' ',CONCAT(e.employee,N' '+NCHAR(8212)+N' ',e.name),e.work_email,e.work_location,e.job_title,e.grade,e.primary_skill,
       CASE WHEN e.department_id IS NOT NULL THEN CONCAT_WS(N' '+NCHAR(8594)+N' ',e.delivery_unit,e.portfolio,e.client,e.project) END,
       CASE WHEN e.manager_id IS NOT NULL THEN CONCAT(N'Manager ',COALESCE(b.name,p.display_name),N' (',e.manager_code,N')') END,
       CASE WHEN e.object_id IS NOT NULL THEN CONCAT(N'Verified Entra Object ID ',e.object_id) END) AS label
     FROM #employees e
     LEFT JOIN #employees b ON b.id=e.manager_id
     LEFT JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=e.manager_id
     ORDER BY e.row_num FOR JSON PATH);
 ELSE BEGIN
   INSERT dbo.AccessPerson(account_id,person_id,employee_code,display_name,active,job_title,grade,primary_capability_id,work_email,work_location,entra_object_id)
     SELECT @account_id,id,employee,name,1,job_title,grade,skill_id,work_email,work_location,object_id FROM #employees;
   INSERT dbo.AccessOrgAssignment(account_id,person_id,manager_id,department_id,team_id)
     SELECT @account_id,id,manager_id,CASE WHEN team_id IS NULL THEN department_id END,team_id
     FROM #employees WHERE manager_id IS NOT NULL OR department_id IS NOT NULL;
   IF EXISTS(SELECT 1 FROM #employees e WHERE e.manager_id IS NOT NULL AND dbo.AccessReportingValid(@account_id,e.id)<>1)
     THROW 51000,'Reporting line changed. Preview again.',1;
   INSERT dbo.AccessAudit(account_id,revision,actor_id,action,target_id,after_json)
     SELECT @account_id,@current+ROW_NUMBER() OVER (ORDER BY e.row_num),@actor_id,'person.created',e.id,
      (SELECT e.employee AS employeeCode,e.name AS displayName,CAST(1 AS bit) AS active,e.job_title AS jobTitle,e.grade,
        e.skill_id AS primaryCapabilityId,CASE WHEN e.team_id IS NULL THEN e.department_id END AS departmentId,
        e.team_id AS teamId,e.manager_id AS managerId,
        e.object_id AS entraObjectId,CASE WHEN e.object_id IS NOT NULL THEN @identity_tenant END AS entraTenantId,
        N'Employee workbook' AS source FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)
     FROM #employees e;
   SET @current+=@count;
   UPDATE dbo.AccessWorkspace SET revision=@current WHERE account_id=@account_id;
 END;
 SELECT (SELECT @current AS revision,@count AS changed,0 AS duplicates,@count AS added,
   JSON_QUERY(@examples) AS examples FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 COMMIT;
 END TRY BEGIN CATCH
   IF @@TRANCOUNT>0 ROLLBACK;
   THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ExcelEmployeeBulkData TO [skill_management_runtime];
GO
