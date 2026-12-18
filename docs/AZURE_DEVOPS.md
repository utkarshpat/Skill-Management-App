# Skill Management App deployment on Azure

## Current delivery path

The December Dev release uses Azure Pipelines from Azure Repos `main` and targets `SSSkillmgmtAppWebAppDev`. The `Deploy to Dev` stage follows a successful build. Apply required SQL migrations before the new runtime starts serving requests. Track the served frontend and authenticated smoke tests separately from the SQL ledger. [Current company operations](CURRENT_OPERATIONS.md)

The November Deployment Center setup used Azure Repos `production` to serve the company development App Service. Treat that branch mapping as historical. Azure Repos is the delivery remote for the current pipeline. GitHub mirrors approved source pushes.

## Single-build CI and CD

Point Azure Pipelines at root `/azure-pipelines.yml` from **Azure Repos Git**. CI runs on `main` with batching. In pipeline settings, use the YAML trigger. If an Azure Repos branch policy queues this pipeline for pull request validation, remove that pipeline from the build-validation policy during cutover. A PR merge-ref run skips the Build stage and provides no validation. [Azure Repos CI triggers and branch policies](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git?view=azure-devops)

The workflow runs documentation, architecture, type, regression and desktop/mobile browser checks and publishes test and coverage reports. A successful `main` run publishes `skill-management-release` with the compiled Linux runtime ZIP, App Service source ZIP and ordered SQL migration ZIP. The runtime ZIP contains the built API and web files and locked production dependencies. [Pipeline configuration](../azure-pipelines.yml)

API and web regression coverage runs alongside Chromium setup and browser tests on the same agent. Both groups must pass before coverage is merged and release packages are built.

The **Mutation** stage runs Stryker against API proficiency rules, web skill-date validation and team coverage indexing on `main`. It publishes HTML and JSON results and the run log as `mutation-test-reports`. Use the report to find surviving mutations and improve assertions. The initial score is a baseline and has no minimum threshold. Run the same check locally with `npm run test:mutation`.

With the configured Dev service connection, the successful `main` build starts Dev deployment automatically. It downloads that run's runtime ZIP and verifies the expected frontend bundle and `/api/ready`. Readiness requires a successful query through the app's runtime SQL identity. `/api/health` reports process liveness. The optional Production stage has its own manual approval. [Pipeline configuration](../azure-pipelines.yml) · [Deployment jobs](../deploy-appservice.yml)

```mermaid
flowchart LR
    A["Azure Repos main"] --> B["ADO tests and build"]
    B --> C["Publish release packages"]
    C --> D["Deploy to Dev"]
    D --> E["Verify expected bundle and SQL readiness"]
    E --> F["Optional Production approval"]
    C -. "Same runtime ZIP" .-> F
    F --> G["Deploy and verify Production"]
```

### Cut over the Dev App Service

Set `ANNOUNCEMENT_PREVIEW_RECEIPT_SECRET` to a dedicated server-only secret to
rotate announcement preview receipts independently of Microsoft sign-in. Until
set, the server uses the existing OIDC client secret for compatibility. Hosted
demo deployments require a 16–256 character access code and limit failed
attempts per client on each instance.

Use these cutover steps when setting up a new Dev environment or replacing a Deployment Center connection. The repository currently defaults the Dev service connection to `skill-management-app-dev`.

1. Create an Azure Resource Manager service connection using workload identity federation, for example `skill-management-app-dev`. Scope access to the development App Service where feasible and authorize the delivery pipeline. [Microsoft service connection setup](https://learn.microsoft.com/en-us/azure/devops/pipelines/library/connect-to-azure?view=azure-devops)
2. Confirm the target resource group `SS_SkillMgmtApp_Dev`, App Service `SSSkillmgmtAppWebAppDev` and current source deployment settings. Set the `appServiceConnection` default to the authorized connection and confirm the `main` run publishes the release and reaches the Dev stage.
3. During the cutover window, disconnect the Azure Repos source in Deployment Center and disable remote build by setting `SCM_DO_BUILD_DURING_DEPLOYMENT` and `ENABLE_ORYX_BUILD` to `false`. Keep the existing runtime identity, application startup and SQL/AI settings. [App Service ZIP deployment](https://learn.microsoft.com/en-us/azure/app-service/deploy-zip)
4. Apply required SQL migration ZIP scripts before the deployment runs. Verify the expected frontend and `/api/ready`, then check sign-in and representative employee, manager, Business Analytics and Admin workflows. [Migration runbook](AZURE_MIGRATION_RUNBOOK.md#19-apply-performance-migrations-136-through-138)

If the `production` branch still carries the old pipeline YAML, its next promotion must include the new YAML so it stops triggering its own CI.

### Enable Production when its environment is ready

Set `productionAppServiceConnection`, `productionResourceGroup`, `productionAppName` and `productionUrl` to the Production environment's values. The Production stage becomes available after successful Dev deployment in the same run and waits for its own manual approval. Configure the Production App Service for ready-to-run ZIP deployment before approving it. Both stages use the same archive. [Shared deployment jobs](../deploy-appservice.yml)

If cutover fails, keep traffic on the last verified release where available. Restore the previous reviewed source-deployment configuration or redeploy the last known good package through the active delivery path. Check application/schema compatibility before rolling back a release. [Azure migration and rollback runbook](AZURE_MIGRATION_RUNBOOK.md)
