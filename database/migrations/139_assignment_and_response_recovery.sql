-- Keep the exact assignment count, but page directly from the roster.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.ReadRoleAssignmentSelection')),@old nvarchar(max),@from nvarchar(max);
SET @from=N'FROM dbo.AccessPerson p
   LEFT JOIN dbo.AccessOrgAssignment a ON a.account_id=p.account_id AND a.person_id=p.person_id
   LEFT JOIN dbo.AccessOrgNode t ON t.account_id=a.account_id AND t.node_id=a.team_id
   WHERE p.account_id=@account_id AND (@department IS NULL OR COALESCE(a.department_id,t.parent_id)=@department)
    AND (@search=N'''' OR CHARINDEX(@search COLLATE Latin1_General_100_CI_AS,CONCAT(p.display_name,N'' '',p.employee_code))>0)';
SET @old=N'SELECT p.person_id,p.employee_code INTO #matching '+@from+N';
  SELECT @total=COUNT(*) FROM #matching;
  INSERT #selected SELECT person_id FROM #matching ORDER BY employee_code,person_id OFFSET (@page-1)*@size ROWS FETCH NEXT @size ROWS ONLY;';
SET @sql=REPLACE(@sql,CHAR(13),N''); SET @old=REPLACE(@old,CHAR(13),N'');
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected assignment page definition.',1;
SET @sql=REPLACE(@sql,@old,N'SELECT @total=COUNT(*) '+@from+N' OPTION(RECOMPILE);
  INSERT #selected SELECT p.person_id '+@from+N' ORDER BY p.employee_code,p.person_id OFFSET (@page-1)*@size ROWS FETCH NEXT @size ROWS ONLY OPTION(RECOMPILE);');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- Receipt metadata is retained for at least 90 days. The audit is independent.
-- Backfill existing receipts at installation so they receive the full grace period.
ALTER TABLE dbo.RoleAssignmentReceipt ADD created_at datetime2(7) NOT NULL
 CONSTRAINT DF_RoleAssignmentReceipt_created_at DEFAULT SYSUTCDATETIME();
CREATE INDEX IX_RoleAssignmentReceipt_retention ON dbo.RoleAssignmentReceipt(account_id,created_at,revision);
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.SaveRoleAssignments')),@old nvarchar(max);
SET @old=N'SELECT @saved_count AS savedCount,@revision+@saved_count AS revision;';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected assignment receipt definition.',1;
SET @sql=REPLACE(@sql,@old,N'DELETE TOP(100) FROM dbo.RoleAssignmentReceipt
  WHERE account_id=@account_id AND created_at<DATEADD(day,-90,SYSUTCDATETIME()) AND revision<@revision;
 '+@old);
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- Seek by immutable person ID. Retain the legacy employee-code fallback for existing clients.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.AnnouncementWorkspace')),@old nvarchar(max);
SET @old=N'SELECT @scan_id=p.person_id FROM dbo.AccessPerson p WHERE p.account_id=@account_id AND p.employee_code=JSON_VALUE(@payload,''$.after.employeeCode'');';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response cursor definition.',1;
SET @sql=REPLACE(@sql,@old,N'SET @scan_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,''$.after.personId''));
     IF JSON_VALUE(@payload,''$.after.personId'') IS NULL
      '+@old);
SET @old=N'CONVERT(varchar(33),r.submitted_at,126) AS at,p.employee_code AS employeeCode';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response cursor projection.',1;
SET @sql=REPLACE(@sql,@old,@old+N',r.person_id AS personId');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
