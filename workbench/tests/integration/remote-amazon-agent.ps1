param([string]$CollectorDirectory = "$PSScriptRoot/../../apps/remote-amazon-win")
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
. (Join-Path $CollectorDirectory 'Collector.ps1')

if ((Get-CollectorHttpError 'AMAZON_LWA' 401 '{"error":"invalid_client","error_description":"private fixture"}') -ne 'AMAZON_LWA_HTTP_401_INVALID_CLIENT') { throw 'Missing or unsafe Amazon diagnostic' }
if ((Get-CollectorHttpError 'AMAZON_LWA' 400 '{"error":"invalid_grant"}') -ne 'AMAZON_LWA_HTTP_400_INVALID_GRANT') { throw 'Missing grant diagnostic' }
if ((Get-CollectorHttpError 'ERP_PAIR' 401 '{"error":"invalid_client"}') -ne 'ERP_PAIR_HTTP_401') { throw 'ERP diagnostic mislabeled' }
if ((Get-CollectorHttpError 'AMAZON_LWA' 401 '{"error":"test-secret-should-not-appear"}') -ne 'AMAZON_LWA_HTTP_401') { throw 'Unexpected data in diagnostic' }

$script:calls = @()
function Invoke-CollectorJson($Uri, $Method, $Headers, $Body, $ContentType) {
    $script:calls += $Uri.AbsoluteUri
    if ($Uri.Host -eq 'api.amazon.com') { return @{access_token='local-token'; expires_in=3600} }
    if ($Headers['x-amz-access-token'] -ne 'local-token') { throw 'Missing the locally obtained token' }
    if ($Uri.AbsolutePath.StartsWith('/listings/')) {
        if ($Uri.AbsolutePath -ne '/listings/2021-08-01/items/NEWSELLER') { throw 'REQUEST_HTTP_403' }
        return @{items=@()}
    }
    if ($Uri.AbsolutePath -eq '/orders/2026-01-01/orders') {
        if ($Uri.Query -notmatch 'paginationToken=second' -or $Uri.Query -notmatch 'includedData=PROCEEDS%2CFULFILLMENT%2CCANCELLATION') { throw 'Unexpected orders query' }
        return ('{"orders":[{"orderId":"demo","buyer":{"name":"PII-FIXTURE"},"fulfillment":{"address":"PII-FIXTURE"},"salesChannel":{"marketplaceId":"ATVPDKIKX0DER"},"orderItems":[{"orderItemId":"1","quantityOrdered":2,"fulfillment":{"quantityFulfilled":1,"trackingNumber":"PII-FIXTURE"},"proceeds":{"breakdowns":[{"type":"ITEM","subtotal":{"amount":"1.23","currencyCode":"USD"}}]}}]}],"pagination":{}}' | ConvertFrom-Json)
    }
    if ($Uri.AbsolutePath -eq '/reports/2021-06-30/reports') {
        $inputBody = $Body | ConvertFrom-Json
        if ($inputBody.marketplaceIds[0] -ne 'ATVPDKIKX0DER') { throw 'Wrong marketplace' }
        if ($inputBody.reportType -eq 'GET_MERCHANT_LISTINGS_ALL_DATA' -and $inputBody.reportOptions.preferredReportDocumentLocale -ne 'en_US') { throw 'Missing listing report locale' }
        return @{reportId='test-1'}
    }
    return @{processingStatus='DONE'; reportDocumentId='doc-1'}
}

$credentials = @{clientId='fixture'; clientSecret='fixture'; refreshToken='fixture'; marketplace='ATVPDKIKX0DER'; seller='NEWSELLER'}
$job = @{id='64f3c053-7860-4e9f-9218-39d41afd413a'; reportType='GET_FBA_MYI_ALL_INVENTORY_DATA'; marketplace='ATVPDKIKX0DER'}
if ((New-CollectorReport $credentials $job) -ne 'test-1') { throw 'Unexpected report ID' }
if ((Get-CollectorReport $credentials 'test-1').reportDocumentId -ne 'doc-1') { throw 'Missing document ID' }
if ($script:calls.Count -ne 4) { throw 'Token cache or seller check was not used' }
$job.reportType = 'GET_MERCHANT_LISTINGS_ALL_DATA'
if ((New-CollectorReport $credentials $job) -ne 'test-1') { throw 'Listing report creation failed' }
$credentials.seller = 'OTHERSELLER'
try { New-CollectorReport $credentials $job; throw 'Accepted other seller credentials' }
catch { if ($_.Exception.Message -ne 'SELLER_AUTHORIZATION_FAILED') { throw } }
$credentials.seller = 'NEWSELLER'
$ordersJob = @{id=$job.id;kind='orders';page=2;cursor='second';marketplace=$job.marketplace;from='2026-10-10T00:00:00.000Z';through='2026-10-11T00:00:00.000Z'}
$payload = Get-CollectorOrdersPage $credentials $ordersJob
if ($payload -match 'PII-FIXTURE') { throw 'Unexpected fields escaped the collector' }
$parsed = $payload | ConvertFrom-Json
if ($parsed.page -ne 2 -or $parsed.data.orders[0].orderItems[0].proceeds.breakdowns[0].subtotal.amount -ne '1.23') { throw 'Order conversion lost business fields' }
if ($parsed.data.orders[0].orderItems[0].fulfillment.quantityFulfilled -ne 1) { throw 'Shipped quantity was lost' }
if (-not (Test-CollectorDocumentUri ([uri]'https://bucket.s3.us-east-1.amazonaws.com/sample'))) { throw 'Expected Amazon storage URL' }
if (Test-CollectorDocumentUri ([uri]'https://amazonaws.com.example.test/sample')) { throw 'Invalid download host accepted' }
if (Test-CollectorDocumentUri ([uri]'https://user@bucket.s3.us-east-1.amazonaws.com/sample')) { throw 'Credentialed URL accepted' }
$job.marketplace = 'WRONG'
try { New-CollectorReport $credentials $job; throw 'Accepted wrong marketplace' }
catch { if ($_.Exception.Message -ne 'JOB_SCOPE_MISMATCH') { throw } }
$credentials.shop = 'U4'
$read = @{id=$job.id; shop='U4'; kind='listing'; marketplace='ATVPDKIKX0DER'; url='https://sellingpartnerapi-na.amazon.com/listings/2021-08-01/items/NEWSELLER/Test%2FBlue?marketplaceIds=ATVPDKIKX0DER'}
if ((Get-CollectorReadUri $credentials $read).AbsoluteUri -ne $read.url) { throw 'Expected bound U4 listing read' }
foreach ($invalid in @(
    $read.url.Replace('NEWSELLER','OLDSELLER'),
    $read.url.Replace('ATVPDKIKX0DER','OTHER_MARKET'),
    $read.url.Replace('https:','http:'),
    $read.url.Replace('.amazon.com','.amazon.com.example.test'),
    $read.url.Replace('amazon.com/','amazon.com:442/'),
    ($read.url + '&marketplaceIds=OTHER_MARKET'),
    ($read.url + '&sellerId=OLDSELLER')
)) {
    $wrong = $read.Clone(); $wrong.url = $invalid
    try { Get-CollectorReadUri $credentials $wrong; throw 'Accepted invalid read URL' }
    catch { if ($_.Exception.Message -ne 'READ_SCOPE_MISMATCH') { throw } }
}
$read.kind = 'offer'
$read.url = 'https://sellingpartnerapi-na.amazon.com/products/pricing/v0/items/B000000001/offers?MarketplaceId=ATVPDKIKX0DER'
if ((Get-CollectorReadUri $credentials $read).AbsoluteUri -ne $read.url) { throw 'Expected the Amazon Offer request' }
$dailyQuery = 'query { analytics_sellerAnalytics_2025_03_31 { sellerAnalyticsView(startDate:"2026-11-29", endDate:"2026-12-05", aggregateBy:DAY, marketplaceId:["ATVPDKIKX0DER"]) { startDate endDate totals { reviews { lowRatingReviewCount { value } totalReviewCount { value } } } metrics { groupByKey { asin } metrics { reviews { lowRatingReviewCount { value } totalReviewCount { value } } } } } } }'
$submission = $read.Clone(); $submission.kind = 'review-submit'; $submission.method = 'POST'
$submission.url = 'https://sellingpartnerapi-na.amazon.com/dataKiosk/2023-11-15/queries'
$submission.body = (@{query=$dailyQuery} | ConvertTo-Json -Compress)
if ((Get-CollectorReadUri $credentials $submission).AbsoluteUri -ne $submission.url) { throw 'Expected the Data Kiosk request' }
$submission.body = $submission.body.Replace('reviewCount','inventoryQuantity').Replace('lowRatingReviewCount','inventoryQuantity')
try { Get-CollectorReadUri $credentials $submission; throw 'Accepted a different query' }
catch { if ($_.Exception.Message -ne 'READ_SCOPE_MISMATCH') { throw } }
$file = $read.Clone(); $file.kind = 'image-file'; $file.method = 'GET'; $file.url = 'https://m.media-amazon.com/images/I/fixture.jpg'
if ((Get-CollectorArtifactUri $credentials $file).AbsoluteUri -ne $file.url) { throw 'Expected Amazon image host' }
$file.url += '#fragment'
try { Get-CollectorArtifactUri $credentials $file; throw 'Accepted an image fragment' }
catch { if ($_.Exception.Message -ne 'READ_SCOPE_MISMATCH') { throw } }

$previousData = $env:LOCALAPPDATA
$env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) ('htcerp-test-' + [guid]::NewGuid().ToString('N'))
$appData = Join-Path $env:LOCALAPPDATA 'HTCERP-AmazonCollector'
$lockFile = Join-Path $appData 'collector.lock'
$configFile = Join-Path $appData 'device.dpapi'
$jobPath = Join-Path $appData 'job.dpapi'
$agentFile = Join-Path $CollectorDirectory 'Agent.ps1'
$shell = Join-Path $PSHOME 'powershell.exe'
[IO.Directory]::CreateDirectory($appData) | Out-Null
try {
    $lock = [IO.File]::Open($lockFile,'OpenOrCreate','ReadWrite','None')
    try {
        $result = & $shell -NoProfile -ExecutionPolicy Bypass -File $agentFile -RunOnce
        if ($LASTEXITCODE -ne 1 -or $result -ne 'COLLECTOR_ALREADY_RUNNING') { throw ('Missing stale instance diagnostic: ' + $result) }
    } finally { $lock.Dispose() }
    [IO.File]::WriteAllText($configFile,'bad fixture')
    $result = & $shell -NoProfile -ExecutionPolicy Bypass -File $agentFile -RunOnce
    if ($LASTEXITCODE -ne 1 -or $result -ne 'COLLECTOR_CONFIG_UNREADABLE') { throw ('Missing config diagnostic: ' + $result) }

    $agent = [System.Management.Automation.Language.Parser]::ParseFile($agentFile, [ref]$null, [ref]$null)
    $functions = @('Reveal-CollectorSecret','Get-CollectorSafeError','Write-CollectorState','Read-CollectorState','Invoke-CollectorLegacyJob')
    $definitions = $agent.FindAll({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $functions
    }, $false)
    . ([scriptblock]::Create(($definitions.Extent.Text -join [Environment]::NewLine)))
    try { throw [ArgumentOutOfRangeException]::new('private fixture parameter') }
    catch {
        $diagnostic = Get-CollectorSafeError $_ 'COLLECTOR_REQUEST_FAILED'
        if ($diagnostic -ne 'COLLECTOR_REQUEST_FAILED [ArgumentOutOfRangeException]') { throw 'Unsafe or missing fallback diagnostic.' }
    }
    $script:orderFetches = 0
    $script:orderUploads = 0
    $script:largeOrderPage = (@{page=184;data=@{orders=@(
        for ($item=1; $item -le 400; $item++) { @{item=$item;title=('ORDER-CHECKPOINT-FIXTURE ' + ('X' * 240))} }
    )}} | ConvertTo-Json -Depth 6 -Compress)
    if ($script:largeOrderPage.Length -le 65536) { throw 'Order fixture is too small.' }
    function Get-CollectorOrdersPage($Config, $Job) {
        $script:orderFetches++
        return $script:largeOrderPage
    }
    function Send-CollectorOrdersPage($Config, $Job, [string]$Body) {
        $saved = Read-CollectorState $jobPath
        if ($saved.page -ne 184 -or $saved.body -ne $script:largeOrderPage -or $Body -ne $saved.body) {
            throw 'The updated page was not saved and submitted.'
        }
        if ([IO.File]::ReadAllText($jobPath).Contains('ORDER-CHECKPOINT-FIXTURE')) { throw 'Order checkpoint was not encrypted.' }
        $script:orderUploads++
        if ($script:orderUploads -eq 1) { throw 'ERP_ORDER_UPLOAD_HTTP_500' }
        return 'pending'
    }
    $jobId = '11111111-1111-4111-8111-111111111111'
    # ERP accepted page 183 but the collector never received its acknowledgement.
    $previousCheckpoint = @{id=$jobId;page=183;body='fixture-page-183'} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($jobPath,(ConvertTo-SecureString $previousCheckpoint -AsPlainText -Force | ConvertFrom-SecureString))
    $nextOrderJob = @{id=$jobId;shop='U4';marketplace=$credentials.marketplace;kind='orders';page=184}
    try {
        Invoke-CollectorLegacyJob $credentials $nextOrderJob
        throw 'The first upload should have failed.'
    } catch { if ($_.Exception.Message -ne 'ERP_ORDER_UPLOAD_HTTP_500') { throw } }
    Invoke-CollectorLegacyJob $credentials $nextOrderJob
    if ($script:orderFetches -ne 1 -or $script:orderUploads -ne 2 -or [IO.File]::Exists($jobPath)) {
        throw 'Orders did not resume from the ERP checkpoint.'
    }
} finally {
    [IO.File]::Delete($jobPath)
    [IO.File]::Delete($configFile)
    [IO.File]::Delete($lockFile)
    [IO.Directory]::Delete($appData)
    [IO.Directory]::Delete($env:LOCALAPPDATA)
    $env:LOCALAPPDATA = $previousData
}
Write-Output 'Collector protocol tests passed.'
