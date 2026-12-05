$script:CollectorToken = $null
$script:CollectorTokenExpiry = [datetime]::MinValue
$script:CollectorLimit = 16 * 1024 * 1024
$script:CollectorReadLimit = 1024 * 1024 - 128
$script:CollectorReadSeller = $null
$script:CollectorReadSellerToken = $null

function Get-CollectorHttpError([string]$Stage, [int]$Status, [string]$Detail) {
    $code = "${Stage}_HTTP_$Status"
    if ($Stage -eq 'AMAZON_LWA' -and $Detail) {
        $response = $null
        try { $response = $Detail | ConvertFrom-Json -ErrorAction Stop } catch {}
        if ($response.error -in 'invalid_client','invalid_grant','unauthorized_client','invalid_request','unsupported_grant_type') {
            $code += '_' + $response.error.ToUpperInvariant()
        }
    }
    return $code
}

function Invoke-CollectorJson($Uri, $Method, $Headers, $Body, $ContentType, [string]$FailureStage = 'REQUEST') {
    $arguments = @{
        Uri = $Uri; Method = $Method; Headers = $Headers; TimeoutSec = 30
        UseBasicParsing = $true; MaximumRedirection = 0; ErrorAction = 'Stop'
    }
    if ($null -ne $Body) { $arguments.Body = $Body; $arguments.ContentType = $ContentType }
    try { Invoke-RestMethod @arguments }
    catch {
        if ($_.Exception.Response) { throw (Get-CollectorHttpError $FailureStage ([int]$_.Exception.Response.StatusCode) $_.ErrorDetails.Message) }
        throw ($FailureStage + '_NETWORK_FAILED')
    }
}

function Get-CollectorAmazonToken($Config) {
    if ($script:CollectorToken -and $script:CollectorTokenExpiry -gt [datetime]::UtcNow) { return $script:CollectorToken }
    $result = Invoke-CollectorJson ([uri]'https://api.amazon.com/auth/o2/token') Post @{} @{
        grant_type = 'refresh_token'; client_id = $Config.clientId
        client_secret = $Config.clientSecret; refresh_token = $Config.refreshToken
    } 'application/x-www-form-urlencoded' 'AMAZON_LWA'
    if (-not $result.access_token) { throw 'AMAZON_TOKEN_MISSING' }
    $script:CollectorToken = [string]$result.access_token
    $script:CollectorTokenExpiry = [datetime]::UtcNow.AddSeconds([Math]::Max(0, [int]$result.expires_in - 60))
    return $script:CollectorToken
}

function Invoke-CollectorAmazon($Config, [string]$Path, $InputData) {
    $headers = @{ 'x-amz-access-token' = (Get-CollectorAmazonToken $Config) }
    $method = 'Get'; $body = $null
    if ($null -ne $InputData) { $method = 'Post'; $body = $InputData | ConvertTo-Json -Compress }
    try {
        Invoke-CollectorJson ([uri]('https://sellingpartnerapi-na.amazon.com/reports/2021-06-30/' + $Path)) $method $headers $body 'application/json'
    } catch {
        if ($_.Exception.Message -eq 'REQUEST_HTTP_401') { $script:CollectorToken = $null }
        throw
    }
}

function New-CollectorReport($Config, $Job) {
    if (-not (Test-CollectorJobScope $Config $Job)) { throw 'JOB_SCOPE_MISMATCH' }
    Confirm-CollectorSeller $Config
    $parameters = @{reportType = $Job.reportType; marketplaceIds = @($Job.marketplace)}
    if ($Job.reportType -eq 'GET_MERCHANT_LISTINGS_ALL_DATA') {
        $parameters.reportOptions = @{preferredReportDocumentLocale = 'en_US'}
    }
    $response = Invoke-CollectorAmazon $Config reports $parameters
    if ($response.reportId -notmatch '^[A-Za-z0-9-]{1,128}$') { throw 'REPORT_ID_INVALID' }
    return $response.reportId
}

function Confirm-CollectorSeller($Config) {
    if ($Config.seller -notmatch '^[A-Z0-9]{4,32}$') { throw 'SELLER_ID_INVALID' }
    $url = 'https://sellingpartnerapi-na.amazon.com/listings/2021-08-01/items/' + $Config.seller + '?marketplaceIds=' + $Config.marketplace + '&pageSize=1'
    $headers = @{ 'x-amz-access-token' = (Get-CollectorAmazonToken $Config) }
    try { Invoke-CollectorJson ([uri]$url) Get $headers $null $null | Out-Null }
    catch {
        if ($_.Exception.Message -eq 'REQUEST_HTTP_401') { $script:CollectorToken = $null }
        if ($_.Exception.Message -eq 'REQUEST_HTTP_403') { throw 'SELLER_AUTHORIZATION_FAILED' }
        throw
    }
}

function Test-CollectorJobScope($Config, $Job) {
    return $Job.marketplace -eq $Config.marketplace -and
        $Job.reportType -in 'GET_FBA_MYI_ALL_INVENTORY_DATA', 'GET_MERCHANT_LISTINGS_ALL_DATA'
}

function Get-CollectorReport($Config, [string]$ReportId) {
    Invoke-CollectorAmazon $Config ('reports/' + [uri]::EscapeDataString($ReportId)) $null
}

function Test-CollectorDocumentUri([uri]$Uri) {
    return $Uri.IsAbsoluteUri -and $Uri.Scheme -eq 'https' -and $Uri.IsDefaultPort -and
        -not $Uri.UserInfo -and $Uri.DnsSafeHost.EndsWith('.amazonaws.com', [StringComparison]::OrdinalIgnoreCase)
}

function Get-CollectorReportBytes($Config, [string]$DocumentId) {
    $document = Invoke-CollectorAmazon $Config ('documents/' + [uri]::EscapeDataString($DocumentId)) $null
    $uri = [uri]$document.url
    if (-not (Test-CollectorDocumentUri $uri)) { throw 'REPORT_DOWNLOAD_HOST_INVALID' }
    if ($document.compressionAlgorithm -and $document.compressionAlgorithm -ne 'GZIP') { throw 'REPORT_COMPRESSION_INVALID' }
    $client = New-CollectorHttpClient
    $memory = New-Object IO.MemoryStream
    $timeout = New-Object System.Threading.CancellationTokenSource (120000)
    try {
        $response = $client.GetAsync($uri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead, $timeout.Token).GetAwaiter().GetResult()
        try {
            if (-not $response.IsSuccessStatusCode) { throw ('DOWNLOAD_HTTP_' + [int]$response.StatusCode) }
            $charset = [string]$response.Content.Headers.ContentType.CharSet
            if ($response.Content.Headers.ContentLength -gt $script:CollectorLimit) { throw 'REPORT_TOO_LARGE' }
            $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            try {
                $buffer = New-Object byte[] 65536
                while (($count = $stream.ReadAsync($buffer, 0, $buffer.Length, $timeout.Token).GetAwaiter().GetResult()) -gt 0) {
                    if ($memory.Length + $count -gt $script:CollectorLimit) { throw 'REPORT_TOO_LARGE' }
                    $memory.Write($buffer, 0, $count)
                }
            } finally { $stream.Dispose() }
        } finally { $response.Dispose() }
        if (-not $memory.Length) { throw 'REPORT_EMPTY' }
        if ($charset) {
            $charset = $charset.Trim('"', "'").ToLowerInvariant()
            if ($charset -eq 'utf8') { $charset = 'utf-8' }
            if ($charset -eq 'cp1252') { $charset = 'windows-1252' }
        }
        return @{bytes=$memory.ToArray();charset=$charset}
    } finally { $timeout.Dispose(); $memory.Dispose(); $client.Dispose() }
}

function New-CollectorHttpClient([switch]$Decompress) {
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false
    if ($Decompress) { $handler.AutomaticDecompression = [Net.DecompressionMethods]::GZip -bor [Net.DecompressionMethods]::Deflate }
    $client = New-Object System.Net.Http.HttpClient $handler
    $client.Timeout = [timespan]::FromSeconds(120)
    return $client
}

function Send-CollectorReport($Config, $Job, [string]$ReportId, [byte[]]$Bytes, [string]$SourceAt, [string]$Charset) {
    $client = New-CollectorHttpClient
    $content = [System.Net.Http.ByteArrayContent]::new($Bytes)
    $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::new('application/octet-stream')
    $client.DefaultRequestHeaders.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Config.token)
    $client.DefaultRequestHeaders.Add('x-report-id', $ReportId)
    $client.DefaultRequestHeaders.Add('x-collector-protocol', '2')
    if ($SourceAt) { $client.DefaultRequestHeaders.Add('x-report-source-at', $SourceAt) }
    if ($Charset) { $client.DefaultRequestHeaders.Add('x-report-charset', $Charset) }
    try {
        $response = $client.PostAsync((Get-CollectorErpUri $Config ('/jobs/' + $Job.id + '/report')), $content).GetAwaiter().GetResult()
        try {
            if (-not $response.IsSuccessStatusCode) { throw ('UPLOAD_HTTP_' + [int]$response.StatusCode) }
            $receipt = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
            if ($receipt.id -ne $Job.id -or $receipt.status -ne 'ready' -or $receipt.bytes -ne $Bytes.Length) { throw 'UPLOAD_RECEIPT_INVALID' }
        } finally { $response.Dispose() }
    } finally { $content.Dispose(); $client.Dispose() }
}

function Get-CollectorErpUri($Config, [string]$Path) {
    return [uri]($Config.erp + '/api/remote-amazon-device' + $Path)
}

function Invoke-CollectorErp($Config, [string]$Path, $InputData) {
    $headers = @{}
    if ($Config.token) { $headers.Authorization = 'Bearer ' + $Config.token }
    $stage = if ($Path -eq '/pair') { 'ERP_PAIR' } else { 'ERP_DEVICE' }
    Invoke-CollectorJson (Get-CollectorErpUri $Config $Path) Post $headers ($InputData | ConvertTo-Json -Compress) 'application/json' $stage
}

function Get-CollectorOrdersPage($Config, $Job) {
    if ($Job.kind -ne 'orders' -or $Job.marketplace -ne $Config.marketplace) { throw 'JOB_SCOPE_MISMATCH' }
    Confirm-CollectorSeller $Config
    $parameters = @{
        marketplaceIds = $Config.marketplace
        maxResultsPerPage = '40'
        includedData = 'PROCEEDS,FULFILLMENT,CANCELLATION'
    }
    if ($Job.basis -eq 'created') {
        $parameters.createdAfter = $Job.from; $parameters.createdBefore = $Job.through
    } else {
        $parameters.lastUpdatedAfter = $Job.from; $parameters.lastUpdatedBefore = $Job.through
    }
    if ($Job.cursor) { $parameters.paginationToken = $Job.cursor }
    $query = ($parameters.GetEnumerator() | ForEach-Object { $_.Key + '=' + [uri]::EscapeDataString($_.Value) }) -join '&'
    $url = [uri]('https://sellingpartnerapi-na.amazon.com/orders/2026-01-01/orders?' + $query)
    $headers = @{ 'x-amz-access-token' = (Get-CollectorAmazonToken $Config) }
    try { $page = Invoke-CollectorJson $url Get $headers $null $null 'AMAZON_ORDERS' }
    catch {
        if ($_.Exception.Message -eq 'AMAZON_ORDERS_HTTP_401') { $script:CollectorToken = $null }
        throw
    }
    if (-not $page.PSObject.Properties['orders'] -or $null -eq $page.orders) { throw 'ORDER_PAGE_INVALID' }
    # Keep only the business fields that the existing ERP performance parser uses.
    $orders = @(foreach ($source in $page.orders) {
        [ordered]@{
            orderId=$source.orderId; createdTime=$source.createdTime; lastUpdatedTime=$source.lastUpdatedTime
            programs=$source.programs; salesChannel=@{marketplaceId=$source.salesChannel.marketplaceId}
            fulfillment=@{fulfillmentStatus=$source.fulfillment.fulfillmentStatus; fulfilledBy=$source.fulfillment.fulfilledBy}
            orderItems=@(foreach ($item in $source.orderItems) {
                $cancellation = $null
                if ($item.cancellation.cancellationExecution) {
                    $stage = $item.cancellation.cancellationExecution
                    $cancellation = @{cancellationExecution=@{cancelledBy=$stage.cancelledBy;cancelReason=$stage.cancelReason}}
                }
                [ordered]@{
                    orderItemId=$item.orderItemId; quantityOrdered=$item.quantityOrdered
                    product=@{sellerSku=$item.product.sellerSku; asin=$item.product.asin; title=$item.product.title}
                    proceeds=(Select-CollectorOrderProceeds $item.proceeds); cancellation=$cancellation
                    fulfillment=@{
                        quantityFulfilled=$item.fulfillment.quantityFulfilled
                        quantityUnfulfilled=$item.fulfillment.quantityUnfulfilled
                    }
                }
            })
        }
    })
    $inputData = [ordered]@{ page = $Job.page; cursor = $Job.cursor; data = @{ orders=$orders; pagination=@{nextToken=$page.pagination.nextToken} } }
    return $inputData | ConvertTo-Json -Compress -Depth 32
}

function Select-CollectorOrderProceeds($Proceeds) {
    if ($null -eq $Proceeds) { return $null }
    $breakdowns = @(foreach ($part in $Proceeds.breakdowns) {
        @{
            type=$part.type; status=$part.status
            subtotal=(Select-CollectorMoney $part.subtotal)
            detailedBreakdowns=@(foreach ($detail in $part.detailedBreakdowns) {
                @{subtype=$detail.subtype;value=(Select-CollectorMoney $detail.value)}
            })
        }
    })
    return @{proceedsTotal=(Select-CollectorMoney $Proceeds.proceedsTotal);grandTotal=(Select-CollectorMoney $Proceeds.grandTotal);breakdowns=$breakdowns}
}

function Select-CollectorMoney($Money) {
    if ($null -eq $Money) { return $null }
    return @{amount=$Money.amount;currencyCode=$Money.currencyCode}
}

function Send-CollectorOrdersPage($Config, $Job, [string]$Body) {
    $headers = @{ Authorization = 'Bearer ' + $Config.token }
    $result = Invoke-CollectorJson (Get-CollectorErpUri $Config ('/jobs/' + $Job.id + '/orders')) Post $headers $Body 'application/json; charset=utf-8' 'ERP_ORDER_UPLOAD'
    if ($result.page -ne $Job.page -or $result.status -notin 'pending','ready') { throw 'ORDER_RECEIPT_INVALID' }
    return $result.status
}

function Get-CollectorTaskUri($Config, $Job) {
    $uri = $null
    if ($Config.shop -cne 'U4' -or $Job.shop -cne 'U4' -or $Config.marketplace -cne 'ATVPDKIKX0DER' -or
        $Job.marketplace -cne $Config.marketplace -or $Config.seller -cnotmatch '^[A-Z0-9]{4,32}$' -or
        $Job.id -notmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        -not [uri]::TryCreate($Job.url, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -ne 'https' -or
        -not $uri.IsDefaultPort -or $uri.UserInfo -or $uri.Fragment) { throw 'READ_SCOPE_MISMATCH' }
    return $uri
}

function Get-CollectorReadUri($Config, $Job) {
    $uri = Get-CollectorTaskUri $Config $Job
    if ($uri.DnsSafeHost -ne 'sellingpartnerapi-na.amazon.com') { throw 'READ_SCOPE_MISMATCH' }
    $method = if ($Job.method) { $Job.method } else { 'GET' }
    $expected = if ($Job.kind -in 'review-submit','fees') { 'POST' } else { 'GET' }
    if ($method -cne $expected) { throw 'READ_SCOPE_MISMATCH' }

    $seller = [regex]::Escape($Config.seller)
    $path = switch -CaseSensitive ($Job.kind) {
        'sales'    { '^/sales/v1/orderMetrics$' }
        'listing'  { "^/listings/2021-08-01/items/$seller/[^/]+$" }
        'listings' { "^/listings/2021-08-01/items/$seller$" }
        'catalog'  { '^/catalog/2022-04-01/items$' }
        'offer'    { '^/products/pricing/v0/items/[A-Z0-9]{10}/offers$' }
        'feedback' { '^/customerFeedback/2024-06-01/items/[A-Z0-9]{10}/reviews/topics$' }
        'image'    { '^/catalog/2022-04-01/items/[A-Z0-9]{10}$' }
        'review-submit' { '^/dataKiosk/2023-11-15/queries$' }
        'review-status' { '^/dataKiosk/2023-11-15/queries/[A-Za-z0-9_.:%-]+$' }
        'review-document' { '^/dataKiosk/2023-11-15/documents/[A-Za-z0-9_.:%-]+$' }
        'fees' { '^/products/fees/v0/feesEstimate$' }
        'inventory-delta' { '^/fba/inventory/v1/summaries$' }
        default { throw 'READ_SCOPE_MISMATCH' }
    }
    if ($uri.AbsolutePath -cnotmatch $path) { throw 'READ_SCOPE_MISMATCH' }
    if ($Job.kind -in 'review-submit','review-status','review-document','fees') {
        if ($uri.Query) { throw 'READ_SCOPE_MISMATCH' }
        if ($expected -eq 'POST') { Confirm-CollectorReadPayload $Config $Job }
        return $uri
    }
    Add-Type -AssemblyName System.Web
    $query = [System.Web.HttpUtility]::ParseQueryString($uri.Query)
    $market = if ($Job.kind -in 'offer','feedback') { 'marketplaceId' } else { 'marketplaceIds' }
    if ($query[$market] -cne $Config.marketplace -or $query['sellerId']) { throw 'READ_SCOPE_MISMATCH' }
    if ($Job.kind -eq 'inventory-delta' -and ($query['granularityId'] -cne $Config.marketplace -or $query['granularityType'] -cne 'Marketplace' -or $query['details'] -cne 'true' -or -not $query['startDateTime'])) { throw 'READ_SCOPE_MISMATCH' }
    return $uri
}

function Confirm-CollectorReadPayload($Config, $Job) {
    if ($Job.body -isnot [string] -or $Job.body.Length -gt 24000) { throw 'READ_SCOPE_MISMATCH' }
    try { $body = $Job.body | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'READ_SCOPE_MISMATCH' }
    if ($Job.kind -eq 'review-submit') {
        if ($body.query -isnot [string] -or @($body.PSObject.Properties.Name | Where-Object { $_ -notin 'query','paginationToken' }).Count) { throw 'READ_SCOPE_MISMATCH' }
        $query = $body.query -replace '\s',''
        $daily = 'query{analytics_sellerAnalytics_2025_03_31{sellerAnalyticsView(startDate:"START",endDate:"END",aggregateBy:DAY,marketplaceId:["ATVPDKIKX0DER"]){startDateendDatetotals{reviews{lowRatingReviewCount{value}totalReviewCount{value}}}metrics{groupByKey{asin}metrics{reviews{lowRatingReviewCount{value}totalReviewCount{value}}}}}}}'
        $pattern = '^' + [regex]::Escape($daily).Replace('START','[0-9]{4}-[0-9]{2}-[0-9]{2}').Replace('END','[0-9]{4}-[0-9]{2}-[0-9]{2}') + '$'
        if ($query -cnotmatch $pattern -or ($body.paginationToken -and ($body.paginationToken -isnot [string] -or $body.paginationToken.Length -gt 1500))) { throw 'READ_SCOPE_MISMATCH' }
    } elseif ($Job.kind -eq 'fees') {
        if ($Job.body -notmatch '^\s*\[' -or @($body).Count -lt 1 -or @($body).Count -gt 20) { throw 'READ_SCOPE_MISMATCH' }
        foreach ($row in @($body)) {
            $estimate = $row.FeesEstimateRequest
            if ($row.IdType -cne 'SellerSKU' -or -not $row.IdValue -or $row.IdValue.Length -gt 180 -or
                $estimate.Identifier -cne $row.IdValue -or $estimate.MarketplaceId -cne $Config.marketplace -or
                $estimate.IsAmazonFulfilled -ne $true -or $estimate.PriceToEstimateFees.ListingPrice.CurrencyCode -cne 'USD' -or
                $estimate.PriceToEstimateFees.ListingPrice.Amount -le 0) { throw 'READ_SCOPE_MISMATCH' }
        }
    } else { throw 'READ_SCOPE_MISMATCH' }
}

function Get-CollectorArtifactUri($Config,$Job) {
    $uri = Get-CollectorTaskUri $Config $Job
    if ($Job.method -cne 'GET') { throw 'READ_SCOPE_MISMATCH' }
    if ($Job.kind -eq 'image-file' -and $uri.DnsSafeHost -match '(^|\.)(media-amazon\.com|ssl-images-amazon\.com|images-amazon\.com|images\.amazon\.com)$') { return $uri }
    if ($Job.kind -eq 'review-file' -and (Test-CollectorDocumentUri $uri)) { return $uri }
    throw 'READ_SCOPE_MISMATCH'
}

function Read-CollectorRemoteBody($Response, $Timeout) {
    if ($Response.Content.Headers.ContentLength -gt $script:CollectorReadLimit) { return $null }
    $stream = $Response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $memory = New-Object IO.MemoryStream
    try {
        $buffer = New-Object byte[] 65536
        while (($count = $stream.ReadAsync($buffer, 0, $buffer.Length, $Timeout.Token).GetAwaiter().GetResult()) -gt 0) {
            if ($memory.Length + $count -gt $script:CollectorReadLimit) { return $null }
            $memory.Write($buffer, 0, $count)
        }
        $text = [Text.UTF8Encoding]::new($false, $true).GetString($memory.ToArray()).TrimStart([char]0xfeff)
        if ($text -notmatch '^\s*[\[{]') { return $null }
        return $text
    } finally { $stream.Dispose(); $memory.Dispose() }
}

function Get-CollectorRemoteRead($Config, $Job) {
    $uri = Get-CollectorReadUri $Config $Job
    $token = Get-CollectorAmazonToken $Config
    if ($script:CollectorReadSeller -cne $Config.seller -or $script:CollectorReadSellerToken -cne $token) {
        Confirm-CollectorSeller $Config
        $script:CollectorReadSeller = $Config.seller
        $script:CollectorReadSellerToken = $token
    }
    $client = New-CollectorHttpClient
    $timeout = New-Object System.Threading.CancellationTokenSource (30000)
    $client.DefaultRequestHeaders.Add('x-amz-access-token', $token)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('HTCERP-AmazonCollector/0.4.3')
    $method = if ($Job.method -ceq 'POST') { [System.Net.Http.HttpMethod]::Post } else { [System.Net.Http.HttpMethod]::Get }
    $request = [System.Net.Http.HttpRequestMessage]::new($method,$uri)
    if ($Job.method -ceq 'POST') { $request.Content=[System.Net.Http.StringContent]::new($Job.body,[Text.Encoding]::UTF8,'application/json') }
    try {
        $response = $client.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead, $timeout.Token).GetAwaiter().GetResult()
        try {
            $status = [int]$response.StatusCode
            if ($status -eq 401) { $script:CollectorToken = $null }
            if ($status -in 401, 429 -or $status -ge 500) { throw "READ_AMAZON_HTTP_$status" }
            $body = 'null'
            if ($response.IsSuccessStatusCode -and $status -notin 204,205) {
                try { $body = Read-CollectorRemoteBody $response $timeout }
                catch [Text.DecoderFallbackException] { $body = $null }
                if ($null -eq $body) { $status = 422; $body = 'null' }
            }
            return ('{"status":' + $status + ',"body":' + $body + '}')
        } finally { $response.Dispose() }
    } finally { $request.Dispose(); $timeout.Dispose(); $client.Dispose() }
}

function Read-CollectorArtifactBytes($Stream,$Timeout,[int]$Limit) {
    $memory = New-Object IO.MemoryStream
    try {
        $buffer = New-Object byte[] 65536
        while (($count = $Stream.ReadAsync($buffer,0,$buffer.Length,$Timeout.Token).GetAwaiter().GetResult()) -gt 0) {
            if ($memory.Length + $count -gt $Limit) { throw 'ARTIFACT_TOO_LARGE' }
            $memory.Write($buffer,0,$count)
        }
        return ,$memory.ToArray()
    } finally { $memory.Dispose() }
}

function Get-CollectorRemoteArtifact($Config,$Job) {
    $uri = Get-CollectorArtifactUri $Config $Job
    $limit = if ($Job.kind -eq 'image-file') { 8 * 1024 * 1024 } else { $script:CollectorLimit }
    $client = New-CollectorHttpClient -Decompress
    $timeout = New-Object System.Threading.CancellationTokenSource (60000)
    try {
        $response = $client.GetAsync($uri,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead,$timeout.Token).GetAwaiter().GetResult()
        try {
            $status = [int]$response.StatusCode
            if ($status -eq 429 -or $status -ge 500) { throw "READ_ARTIFACT_HTTP_$status" }
            if (-not $response.IsSuccessStatusCode) { return $null }
            if ($response.Content.Headers.ContentLength -gt $limit) { throw 'ARTIFACT_TOO_LARGE' }
            $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            try { $bytes = Read-CollectorArtifactBytes $stream $timeout $limit } finally { $stream.Dispose() }
            if ($Job.kind -eq 'review-file' -and $bytes.Length -gt 2 -and $bytes[0] -eq 31 -and $bytes[1] -eq 139) {
                $memory = [IO.MemoryStream]::new($bytes)
                $gzip = [IO.Compression.GZipStream]::new($memory,[IO.Compression.CompressionMode]::Decompress)
                try { $bytes = Read-CollectorArtifactBytes $gzip $timeout $limit }
                finally { $gzip.Dispose(); $memory.Dispose() }
            }
            return @{bytes=$bytes}
        } finally { $response.Dispose() }
    } finally { $timeout.Dispose(); $client.Dispose() }
}

function Send-CollectorRemoteArtifact($Config,$Job,[byte[]]$Bytes) {
    $headers = @{Authorization = 'Bearer ' + $Config.token}
    $result = Invoke-CollectorJson (Get-CollectorErpUri $Config ('/reads/' + $Job.id + '/result')) Post $headers $Bytes 'application/octet-stream' 'ERP_READ_RESULT'
    if ($result.id -ne $Job.id -or $result.status -notin 'ready','failed') { throw 'READ_RECEIPT_INVALID' }
    return $result.status
}

function Send-CollectorRemoteRead($Config, $Job, [string]$Body) {
    $headers = @{Authorization = 'Bearer ' + $Config.token}
    $bytes = [Text.Encoding]::UTF8.GetBytes($Body)
    $result = Invoke-CollectorJson (Get-CollectorErpUri $Config ('/reads/' + $Job.id + '/result')) Post $headers $bytes 'application/json; charset=utf-8' 'ERP_READ_RESULT'
    if ($result.id -ne $Job.id -or $result.status -notin 'ready','failed') { throw 'READ_RECEIPT_INVALID' }
    return $result.status
}
