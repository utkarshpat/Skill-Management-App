-- Stage missing organization placements before importing employee workbook changes.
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
   CAST(NULL AS uniqueidentifier) AS team_id,CAST(NULL AS uniqueidentifier) AS manager_id,
   CAST(1 AS bit) AS active,CAST(0 AS bit) AS existing,CAST(0 AS bit) AS reporting_changed,
   CAST(0 AS bit) AS link_identity,CAST(NULL AS nvarchar(max)) AS before_json,
   CAST(NULL AS nvarchar(max)) AS after_json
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
 UPDATE e SET id=p.person_id,existing=1,active=p.active
 FROM #employees e
 JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.employee_code=e.employee;

 SELECT TOP (1) @badRow=e.row_num FROM #employees e WHERE
   EXISTS(SELECT 1 FROM #employees duplicate WHERE duplicate.row_num<e.row_num
     AND (duplicate.employee=e.employee OR duplicate.work_email=e.work_email))
   OR EXISTS(SELECT 1 FROM dbo.AccessPerson p WHERE p.account_id=@account_id
     AND p.person_id<>e.id AND p.work_email=e.work_email)
 ORDER BY e.row_num;
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': duplicate workbook employee code or work email, or work email belongs to another employee.');
   THROW 51000,@error,1;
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
       WHERE p.account_id=@account_id AND p.person_id<>e.id AND p.entra_object_id=e.object_id)
     OR EXISTS(SELECT 1 FROM dbo.AccessPerson p WHERE p.account_id=@account_id AND p.person_id=e.id
       AND p.entra_object_id<>e.object_id))
   ORDER BY e.row_num;
   IF @badRow IS NOT NULL BEGIN
     SET @error=CONCAT(N'Employees, row ',@badRow,N': Entra Object ID is invalid, duplicated, or conflicts with an existing sign-in link.');
     THROW 51000,@error,1;
   END;
 END;
 -- Resolve children within the specified parent. Stage new IDs without writing during preview.
 SELECT TOP (1) @badRow=row_num FROM #employees
 WHERE (delivery_unit IS NOT NULL OR portfolio IS NOT NULL OR client IS NOT NULL OR project IS NOT NULL)
   AND (delivery_unit IS NULL OR portfolio IS NULL OR client IS NULL)
 ORDER BY row_num;
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': enter Delivery Unit, Portfolio and Account/Client together.');
   THROW 51000,@error,1;
 END;

 CREATE TABLE #placement(
   row_num int PRIMARY KEY,node_id uniqueidentifier NULL,client_id uniqueidentifier NULL
 );
 INSERT #placement(row_num) SELECT row_num FROM #employees WHERE delivery_unit IS NOT NULL;
 CREATE TABLE #requested(
   row_num int PRIMARY KEY,parent_id uniqueidentifier NULL,
   name nvarchar(100) COLLATE DATABASE_DEFAULT NOT NULL,path nvarchar(410) NOT NULL
 );
 CREATE TABLE #placement_nodes(
   node_id uniqueidentifier PRIMARY KEY,parent_id uniqueidentifier NULL,
   name nvarchar(100) COLLATE DATABASE_DEFAULT NOT NULL,path nvarchar(410) NOT NULL,
   level_no int NOT NULL,kind varchar(20) NOT NULL,is_new bit NOT NULL
 );
 DECLARE @level int=1,@node_kind varchar(20),@new_nodes int,@organization_changes nvarchar(max);
 WHILE @level<=4 BEGIN
   SET @node_kind=CASE @level WHEN 1 THEN 'DELIVERY_UNIT' WHEN 2 THEN 'PORTFOLIO'
     WHEN 3 THEN 'DEPARTMENT' ELSE 'TEAM' END;
   DELETE #requested;
   INSERT #requested(row_num,parent_id,name,path)
   SELECT e.row_num,p.node_id,
     CASE @level WHEN 1 THEN e.delivery_unit WHEN 2 THEN e.portfolio WHEN 3 THEN e.client ELSE e.project END,
     CONCAT_WS(N' '+NCHAR(8594)+N' ',e.delivery_unit,
       CASE WHEN @level>=2 THEN e.portfolio END,CASE WHEN @level>=3 THEN e.client END,
       CASE WHEN @level=4 THEN e.project END)
   FROM #placement p JOIN #employees e ON e.row_num=p.row_num
   WHERE @level<4 OR e.project IS NOT NULL;

   SELECT TOP (1) @badRow=r.row_num FROM #requested r
   JOIN dbo.AccessOrgNode n ON n.account_id=@account_id AND n.display_name=r.name
     AND (n.parent_id=r.parent_id OR (n.parent_id IS NULL AND r.parent_id IS NULL))
   WHERE n.active=0 OR n.kind<>@node_kind
   ORDER BY r.row_num;
   IF @badRow IS NOT NULL BEGIN
     SET @error=CONCAT(N'Employees, row ',@badRow,N': an organization name is inactive or already used for another type under this parent.');
     THROW 51000,@error,1;
   END;

   ;WITH unique_requests AS (
     SELECT *,ROW_NUMBER() OVER(PARTITION BY parent_id,name ORDER BY row_num) AS position FROM #requested
   )
   INSERT #placement_nodes(node_id,parent_id,name,path,level_no,kind,is_new)
   SELECT COALESCE(n.node_id,NEWID()),r.parent_id,r.name,r.path,@level,@node_kind,
     CASE WHEN n.node_id IS NULL THEN 1 ELSE 0 END
   FROM unique_requests r
   LEFT JOIN dbo.AccessOrgNode n ON n.account_id=@account_id AND n.display_name=r.name
     AND (n.parent_id=r.parent_id OR (n.parent_id IS NULL AND r.parent_id IS NULL))
   WHERE r.position=1;

   UPDATE p SET node_id=n.node_id,client_id=CASE WHEN @level=3 THEN n.node_id ELSE p.client_id END
   FROM #placement p JOIN #requested r ON r.row_num=p.row_num
   JOIN #placement_nodes n ON n.level_no=@level AND n.name=r.name
     AND (n.parent_id=r.parent_id OR (n.parent_id IS NULL AND r.parent_id IS NULL));
   SET @level+=1;
 END;
 SELECT @new_nodes=COUNT(*) FROM #placement_nodes WHERE is_new=1;
 IF @new_nodes>0 AND (SELECT COUNT(*) FROM dbo.AccessOrgNode WHERE account_id=@account_id)+@new_nodes>1000
   THROW 51000,'Organization node limit reached.',1;
 IF @operation='PREVIEW'
   SELECT @organization_changes=(SELECT kind,path FROM #placement_nodes WHERE is_new=1
     ORDER BY level_no,path,node_id FOR JSON PATH);

 UPDATE e SET skill_id=s.skill_id,department_id=p.client_id,
   team_id=CASE WHEN e.project IS NOT NULL THEN p.node_id END,manager_id=COALESCE(batch.id,m.person_id)
 FROM #employees e
 LEFT JOIN dbo.SkillCatalogue s ON s.account_id=@account_id AND s.status='PUBLISHED' AND s.display_name=e.primary_skill COLLATE Latin1_General_100_CI_AS
 LEFT JOIN #placement p ON p.row_num=e.row_num
 LEFT JOIN #employees batch ON batch.employee=e.manager_code AND batch.active=1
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

 -- Merge supplied fields with the current record. Blank optional cells keep existing values.
 UPDATE e SET
   before_json=(SELECT p.employee_code AS employeeCode,p.display_name AS displayName,p.active,
     p.job_title AS jobTitle,p.grade,p.primary_capability_id AS primaryCapabilityId,
     p.work_email AS workEmail,p.work_location AS workLocation,a.department_id AS departmentId,
     a.team_id AS teamId,a.manager_id AS managerId,p.entra_object_id AS entraObjectId
     FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),
   employee=p.employee_code,
   job_title=COALESCE(e.job_title,p.job_title),grade=COALESCE(e.grade,p.grade),
   work_email=COALESCE(e.work_email,p.work_email),work_location=COALESCE(e.work_location,p.work_location),
   skill_id=COALESCE(e.skill_id,p.primary_capability_id),
   department_id=CASE WHEN e.department_id IS NULL THEN a.department_id WHEN e.team_id IS NULL THEN e.department_id END,
   team_id=CASE WHEN e.department_id IS NULL THEN a.team_id ELSE e.team_id END,
   manager_id=COALESCE(e.manager_id,a.manager_id),
   reporting_changed=CASE WHEN e.manager_id IS NOT NULL AND (a.manager_id IS NULL OR e.manager_id<>a.manager_id) THEN 1 ELSE 0 END,
   object_id=COALESCE(e.object_id,p.entra_object_id)
 FROM #employees e
 JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=e.id
 LEFT JOIN dbo.AccessOrgAssignment a ON a.account_id=@account_id AND a.person_id=e.id;

 UPDATE e SET
   reporting_changed=CASE WHEN existing=0 AND manager_id IS NOT NULL THEN 1 ELSE reporting_changed END,
   link_identity=CASE WHEN supplied_object_id IS NOT NULL AND JSON_VALUE(before_json,'$.entraObjectId') IS NULL THEN 1 ELSE 0 END,
   department_id=CASE WHEN team_id IS NULL THEN department_id END,
   after_json=(SELECT e.employee AS employeeCode,e.name AS displayName,e.active,
     e.job_title AS jobTitle,e.grade,e.skill_id AS primaryCapabilityId,
     e.work_email AS workEmail,e.work_location AS workLocation,
     CASE WHEN e.team_id IS NULL THEN e.department_id END AS departmentId,
     e.team_id AS teamId,e.manager_id AS managerId,e.object_id AS entraObjectId
     FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)
 FROM #employees e;

 -- Validate changed reporting lines against the complete proposed active roster.
 ;WITH edges AS (
   SELECT p.person_id,a.manager_id FROM dbo.AccessPerson p
   LEFT JOIN dbo.AccessOrgAssignment a ON a.account_id=p.account_id AND a.person_id=p.person_id
   WHERE p.account_id=@account_id AND p.active=1 AND NOT EXISTS(SELECT 1 FROM #employees e WHERE e.id=p.person_id)
   UNION ALL
   SELECT id,manager_id FROM #employees WHERE active=1
 )
 SELECT person_id,manager_id INTO #reporting_edges FROM edges;
 CREATE UNIQUE CLUSTERED INDEX IX_report_edges ON #reporting_edges(person_id);
 ;WITH reporting AS (
   SELECT row_num,manager_id,0 AS depth FROM #employees WHERE reporting_changed=1
   UNION ALL
   SELECT r.row_num,e.manager_id,r.depth+1 FROM reporting r
   JOIN #reporting_edges e ON e.person_id=r.manager_id WHERE r.depth<201
 )
 SELECT @badRow=MIN(r.row_num) FROM reporting r WHERE r.depth=201
   OR (r.manager_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM #reporting_edges e WHERE e.person_id=r.manager_id))
 OPTION (MAXRECURSION 202);
 SELECT @badRow=COALESCE(@badRow,MIN(row_num)) FROM #employees WHERE reporting_changed=1 AND active=0;
 IF @badRow IS NOT NULL BEGIN
   SET @error=CONCAT(N'Employees, row ',@badRow,N': reporting line is circular, inactive or invalid.'); THROW 51000,@error,1;
 END;

 ALTER TABLE #employees ADD action varchar(9) NULL;
 UPDATE #employees SET action=CASE WHEN existing=0 THEN 'Add'
   WHEN CONVERT(varbinary(max),before_json)<>CONVERT(varbinary(max),after_json) THEN 'Update' ELSE 'Unchanged' END;
 DECLARE @added int,@updated int,@unchanged int,@bindings int;
 SELECT @added=SUM(CASE WHEN action='Add' THEN 1 ELSE 0 END),@updated=SUM(CASE WHEN action='Update' THEN 1 ELSE 0 END),
   @unchanged=SUM(CASE WHEN action='Unchanged' THEN 1 ELSE 0 END),@bindings=SUM(CONVERT(int,link_identity))
 FROM #employees;
 DECLARE @employee_updates nvarchar(max);
 IF @operation='PREVIEW' BEGIN
   SELECT @employee_updates=(SELECT e.row_num AS row,e.employee AS employeeCode,e.name AS name,e.active,
     (SELECT STRING_AGG(field.label,N', ') WITHIN GROUP(ORDER BY field.position)
      FROM (VALUES (1,'displayName',N'Full name'),(2,'workEmail',N'Work email'),
        (3,'workLocation',N'Work location'),(4,'jobTitle',N'Job title'),(5,'grade',N'Grade'),
        (6,'primaryCapabilityId',N'Primary skill'),(7,'managerId',N'Manager'),
        (8,'entraObjectId',N'Entra Object ID'),(9,'departmentId',N'Organization placement')
      ) field(position,property,label)
      WHERE EXISTS(
        SELECT CONVERT(varbinary(max),JSON_VALUE(e.before_json,CONCAT('$.',field.property)))
        EXCEPT
        SELECT CONVERT(varbinary(max),JSON_VALUE(e.after_json,CONCAT('$.',field.property)))
      ) OR (field.property='departmentId' AND EXISTS(
        SELECT JSON_VALUE(e.before_json,'$.teamId') EXCEPT SELECT JSON_VALUE(e.after_json,'$.teamId')
      ))
     ) AS changedFields
   FROM #employees e WHERE e.action='Update'
   ORDER BY e.row_num FOR JSON PATH);
   SELECT @examples=(SELECT TOP (20) e.row_num AS row,N'Employees' AS section,
     CONCAT_WS(N' '+NCHAR(183)+N' ',e.action,CONCAT(e.employee,N' '+NCHAR(8212)+N' ',e.name),
       e.work_email,e.work_location,e.job_title,e.grade,e.primary_skill,
       CASE WHEN e.client IS NOT NULL THEN CONCAT_WS(N' '+NCHAR(8594)+N' ',e.delivery_unit,e.portfolio,e.client,e.project) END,
       CASE WHEN e.manager_code IS NOT NULL THEN CONCAT(N'Manager ',COALESCE(b.name,p.display_name),N' (',e.manager_code,N')') END,
       CASE WHEN e.supplied_object_id IS NOT NULL THEN CONCAT(N'Entra Object ID ',e.object_id) END) AS label
     FROM #employees e
     LEFT JOIN #employees b ON b.id=e.manager_id
     LEFT JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=e.manager_id
     ORDER BY e.row_num FOR JSON PATH);
 END
 ELSE IF @added+@updated+@new_nodes>0 BEGIN
   -- Save parents first to satisfy organization foreign keys.
   SET @level=1;
   WHILE @level<=4 BEGIN
     INSERT dbo.AccessOrgNode(account_id,node_id,kind,display_name,parent_id,active)
     SELECT @account_id,node_id,kind,name,parent_id,1 FROM #placement_nodes WHERE level_no=@level AND is_new=1;
     SET @level+=1;
   END;
   INSERT dbo.AccessAudit(account_id,revision,actor_id,action,target_id,after_json)
   SELECT @account_id,@current+ROW_NUMBER() OVER (ORDER BY n.level_no,n.path,n.node_id),@actor_id,
     'organization.node.created',n.node_id,
     (SELECT n.node_id AS id,n.kind AS type,n.name,n.parent_id AS parentId,CAST(1 AS bit) AS active,
       N'Employee workbook' AS source FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)
   FROM #placement_nodes n WHERE n.is_new=1;
   SET @current+=@new_nodes;
   INSERT dbo.AccessPerson(account_id,person_id,employee_code,display_name,active,job_title,grade,primary_capability_id,work_email,work_location,entra_object_id)
     SELECT @account_id,id,employee,name,1,job_title,grade,skill_id,work_email,work_location,object_id FROM #employees WHERE action='Add';
   UPDATE p SET display_name=e.name,job_title=e.job_title,grade=e.grade,primary_capability_id=e.skill_id,
     work_email=e.work_email,work_location=e.work_location,entra_object_id=e.object_id
   FROM dbo.AccessPerson p JOIN #employees e ON e.id=p.person_id AND e.action='Update'
   WHERE p.account_id=@account_id;
   UPDATE a SET manager_id=e.manager_id,department_id=e.department_id,team_id=e.team_id
   FROM dbo.AccessOrgAssignment a JOIN #employees e ON e.id=a.person_id AND e.action='Update'
   WHERE a.account_id=@account_id AND (e.reporting_changed=1 OR e.client IS NOT NULL);
   INSERT dbo.AccessOrgAssignment(account_id,person_id,manager_id,department_id,team_id)
     SELECT @account_id,id,manager_id,department_id,team_id
     FROM #employees e WHERE action<>'Unchanged' AND (manager_id IS NOT NULL OR department_id IS NOT NULL OR team_id IS NOT NULL)
       AND NOT EXISTS(SELECT 1 FROM dbo.AccessOrgAssignment a WHERE a.account_id=@account_id AND a.person_id=e.id);
   IF EXISTS(SELECT 1 FROM #employees e WHERE e.reporting_changed=1 AND dbo.AccessReportingValid(@account_id,e.id)<>1)
     THROW 51000,'Reporting line changed. Preview again.',1;
   INSERT dbo.AccessAudit(account_id,revision,actor_id,action,target_id,before_json,after_json)
     SELECT @account_id,@current+ROW_NUMBER() OVER (ORDER BY e.row_num),@actor_id,
       CASE WHEN e.action='Add' THEN 'person.created' ELSE 'person.updated' END,e.id,e.before_json,
       JSON_MODIFY(JSON_MODIFY(e.after_json,'$.source',N'Employee workbook'),
         '$.entraTenantId',CASE WHEN e.link_identity=1 THEN CONVERT(varchar(36),@identity_tenant) END)
     FROM #employees e WHERE e.action<>'Unchanged';
   SET @current+=@added+@updated;
   UPDATE dbo.AccessWorkspace SET revision=@current WHERE account_id=@account_id;
 END;
 SELECT (SELECT @current AS revision,@added+@updated AS changed,0 AS duplicates,
   @added AS added,@updated AS updated,@unchanged AS unchanged,@bindings AS identityBindings,
   @new_nodes AS organizationCreated,JSON_QUERY(@organization_changes) AS organizationChanges,
   JSON_QUERY(@employee_updates) AS employeeUpdates,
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
