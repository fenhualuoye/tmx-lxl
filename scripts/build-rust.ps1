$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$bin=Join-Path (rustc --print sysroot) 'lib\rustlib\x86_64-pc-windows-gnu\bin'
if (-not (Test-Path -LiteralPath $bin)) {throw 'Requires the stable x86_64-pc-windows-gnu toolchain'}
$env:QY_LLD=Join-Path $bin 'rust-lld.exe'
$tools=Join-Path $PWD 'target\build-tools'
New-Item -ItemType Directory -Path $tools -Force | Out-Null
$helper=Join-Path $tools 'dlltool.exe'
if (!(Test-Path -LiteralPath $helper) -or (Get-Item -LiteralPath 'scripts\import-lib.rs').LastWriteTime -gt (Get-Item -LiteralPath $helper).LastWriteTime) {
    rustc --edition=2021 'scripts\import-lib.rs' -o $helper
    if ($LASTEXITCODE -ne 0) {exit $LASTEXITCODE}
}
$env:Path="$tools;$bin\self-contained;$env:Path"
$env:CARGO_PROFILE_DEV_DEBUG='0'
cargo build --locked --bin qianyuan
exit $LASTEXITCODE
