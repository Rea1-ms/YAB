param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-f0-9]{40}$')]
    [string]$Commit,

    [AllowEmptyString()]
    [ValidatePattern('^(v\d+\.\d+\.\d+)?$')]
    [string]$Tag = '',

    [switch]$Upload
)

$ErrorActionPreference = 'Stop'
$repo = 'Rea1-ms/YAB'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json).version
if ($Tag -and $Tag -cne "v$version") {
    throw "发行标签 $Tag 与桌面版本 $version 不一致。"
}

if ($Upload) {
    if (-not $Tag) { throw '上传需要发行标签。' }
    $env:GIT_TERMINAL_PROMPT = '0'
    # 标签可能是轻量标签或附注标签。上传前再次核对它及其实际提交。
    $tagRef = "refs/tags/$Tag"
    $tagResponses = git -C $PSScriptRoot ls-remote --exit-code "https://github.com/$repo.git" $tagRef "$tagRef^{}"
    if ($LASTEXITCODE -ne 0) { throw "无法核对 GitHub 上的 $Tag。" }
    $remoteShas = @{}
    foreach ($line in $tagResponses) {
        $sha, $ref = $line -split "`t", 2
        $remoteShas[$ref] = $sha
    }
    $tagSha = $remoteShas[$tagRef]
    $tagCommit = $remoteShas["$tagRef^{}"] ?? $tagSha
    $head = git -C $PSScriptRoot rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $Commit -notin @($tagSha, $tagCommit) -or $head -ne $tagCommit) {
        throw "GitHub 的 $Tag 与本次构建不一致。"
    }
    $Commit = $tagCommit
}

$Commit = $Commit.ToLowerInvariant()
$releaseRoot = Join-Path $PSScriptRoot 'release' 'ci' $Commit
$variants = [ordered]@{ 'offline' = 'dist'; 'lite' = 'dist:lite'; 'lite-system' = 'dist:lite:system' }

function Get-VariantAssets([string]$Variant) {
    $suffix = if ($Variant -eq 'offline') { '' } else { "-$Variant" }
    $directory = Join-Path $releaseRoot $Variant
    $baseName = "YAB-$version-x64$suffix"
    $installerName = "$baseName-setup.exe"
    $manifestName = "latest$suffix.yml"
    $files = foreach ($name in @($installerName, "$baseName.zip", "$installerName.blockmap", $manifestName)) {
        $file = Get-Item -LiteralPath (Join-Path $directory $name)
        if ($file.PSIsContainer -or $file.Length -eq 0) { throw "发行文件不完整：$($file.FullName)" }
        $file
    }

    # 构建器使用 JSON 写更新清单，格式兼容 YAML。
    $manifest = Get-Content -LiteralPath $files[3].FullName -Raw | ConvertFrom-Json
    $installer = $files[0]
    $url = "https://github.com/$repo/releases/download/v$version/$installerName"
    $hash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA512).Hash
    $digest = [Convert]::ToBase64String([Convert]::FromHexString($hash))
    if ($manifest.version -cne $version -or $manifest.path -cne $url -or $manifest.sha512 -cne $digest -or
        $manifest.files.Count -ne 1 -or $manifest.files[0].url -cne $url -or
        $manifest.files[0].sha512 -cne $digest -or $manifest.files[0].size -ne $installer.Length) {
        throw "更新清单与安装包不一致：$($files[3].FullName)"
    }
    $files
}

if (-not $Upload) {
    $webapp = Join-Path $PSScriptRoot '../webapp'
    pnpm -C $webapp install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "前端依赖安装失败，退出码 $LASTEXITCODE。" }
    pnpm -C $webapp run verify
    if ($LASTEXITCODE -ne 0) { throw "前端检查失败，退出码 $LASTEXITCODE。" }

    $env:YAB_CI_RELEASE_COMMIT = $Commit
    $env:YAB_UPDATE_URL = "https://github.com/$repo/releases/latest/download/"
    foreach ($variant in $variants.Keys) {
        $directory = Join-Path $releaseRoot $variant
        if (Test-Path -LiteralPath $directory -PathType Container) {
            Write-Host "复用桌面产物：$directory"
        } else {
            pnpm -C $PSScriptRoot run $variants[$variant]
            if ($LASTEXITCODE -ne 0) { throw "构建 $variant 失败，退出码 $LASTEXITCODE。" }
        }
        Get-VariantAssets $variant | Out-Null
    }
    node (Join-Path $PSScriptRoot 'ci-retention.cjs') $Commit
    if ($LASTEXITCODE -ne 0) { throw '清理旧构建制品失败。' }
    return
}

$files = @(foreach ($variant in $variants.Keys) { Get-VariantAssets $variant })
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw '构建账号的 PATH 找不到 gh。' }
$uploadToken = if ([Console]::IsInputRedirected) { [Console]::In.ReadLine() }
$previousToken = $env:GH_TOKEN

try {
    if ($uploadToken) { $env:GH_TOKEN = $uploadToken }
    # 列表接口包含当前登录可见的草稿，分页查询可区分没有草稿与请求失败。
    $releaseFilter = ".[] | select(.tag_name == `"$Tag`") | {id, draft, html_url, body}"
    $matches = @(gh api --hostname github.com --paginate "repos/$repo/releases?per_page=100" --jq $releaseFilter)
    if ($LASTEXITCODE -ne 0) { throw '读取 GitHub 发行列表失败。请查看 gh 的错误，并核对远程构建账户的登录或上传密钥。' }
    if ($matches.Count -gt 1) { throw "找到多份使用 $Tag 的发行，请核对 GitHub 发行列表。" }
    $notesFile = Join-Path $PSScriptRoot 'release-notes' "$Tag.md"
    $hasNotes = (Test-Path -LiteralPath $notesFile -PathType Leaf) -and
        -not [string]::IsNullOrWhiteSpace((Get-Content -LiteralPath $notesFile -Raw -Encoding utf8))
    if ($matches.Count -eq 0) {
        $paths = $files.FullName
        $notesArgs = @('--generate-notes')
        if ($hasNotes) {
            $notesArgs = @('--notes-file', $notesFile)
        }
        gh release create $Tag @paths --repo "github.com/$repo" --verify-tag --draft @notesArgs
        if ($LASTEXITCODE -ne 0) { throw "创建或上传 $Tag 发行草稿失败。" }
        return
    }

    $release = $matches[0] | ConvertFrom-Json
    if (-not $release.draft) {
        Write-Host "该版本已发布：$($release.html_url)"
        return
    }

    if ([string]::IsNullOrWhiteSpace($release.body)) {
        if ($hasNotes) {
            gh release edit $Tag --repo "github.com/$repo" --notes-file $notesFile
            if ($LASTEXITCODE -ne 0) { throw "补写 $Tag 草稿的发行说明失败。" }
        } else {
            Write-Warning "发行草稿正文为空，当前标签缺少非空的发行说明：$notesFile"
        }
    }

    $assets = @{}
    $assetRows = gh api --hostname github.com --paginate "repos/$repo/releases/$($release.id)/assets?per_page=100" `
        --jq '.[] | {name, state, digest}'
    if ($LASTEXITCODE -ne 0) { throw "读取 $Tag 草稿附件失败。" }
    foreach ($row in $assetRows) {
        $asset = $row | ConvertFrom-Json
        $assets[$asset.name] = $asset
    }
    $missing = @(foreach ($file in $files) {
        $asset = $assets[$file.Name]
        if (-not $asset) {
            $file.FullName
            continue
        }
        $sha = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($asset.state -cne 'uploaded' -or $asset.digest -cne "sha256:$sha") {
            throw "草稿已有同名但内容不同或未传完的附件：$($file.Name)。请核对 $($release.html_url)。"
        }
    })
    if ($missing.Count -gt 0) {
        gh release upload $Tag @missing --repo "github.com/$repo"
        if ($LASTEXITCODE -ne 0) { throw "补传 $Tag 草稿附件失败。" }
    }
    Write-Host "发行草稿：$($release.html_url)"
} finally {
    $env:GH_TOKEN = $previousToken
}
