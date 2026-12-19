-- Keep functional skill classification and vendor in catalogue workbooks.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.ExcelBulkData'));
DECLARE @old nvarchar(max)=N'MAX(CASE WHEN l.rank=4 THEN l.description END) AS [Expert]';
DECLARE @new nvarchar(max)=@old+N',s.skill_type AS [Skill Type],s.vendor AS [Vendor]';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected ExcelBulkData definition.',1;
SET @sql=REPLACE(@sql,@old,@new);
SET @old=N'GROUP BY s.skill_id,s.display_name,s.category,s.description,s.status';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected catalogue export grouping.',1;
SET @sql=REPLACE(@sql,@old,@old+N',s.skill_type,s.vendor');
SET @old=N'AND (@status='''' OR s.status=@status)';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected catalogue export filter.',1;
SET @sql=REPLACE(@sql,@old,@old+N' AND (ISNULL(JSON_VALUE(@payload,''$.skillType''),'''')='''' OR s.skill_type=JSON_VALUE(@payload,''$.skillType''))');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.ResolveExcelCatalogueRow'));
DECLARE @old nvarchar(max)=N'AND status=@status';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected Excel catalogue comparison.',1;
SET @sql=REPLACE(@sql,@old,@old+N' AND (JSON_VALUE(@definition,''$.skillType'') IS NULL OR (skill_type=JSON_VALUE(@definition,''$.skillType'') AND ISNULL(vendor,N'''')=ISNULL(NULLIF(JSON_VALUE(@definition,''$.vendor''),N''''),N'''')))');
-- The published proficiency framework owns criteria. Compare the values actually saved.
SET @old=N'FROM OPENJSON(@definition,''$.levels'') WITH(rank int,name nvarchar(60),description nvarchar(1000))';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected proficiency comparison.',1;
SET @sql=REPLACE(@sql,@old,N'FROM (SELECT rank,display_name AS name,description FROM dbo.ProficiencyLevel
    WHERE framework_id=''00000000-0000-4000-8000-000000000003'') AS framework_levels');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
