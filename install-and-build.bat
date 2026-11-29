@echo off
rem Installs the .NET 8 SDK if it's missing, then tests and builds BudgetBoard.exe.
rem Everything is also written to build-log.txt next to this file.
setlocal
cd /d "%~dp0"
set "LOG=%~dp0build-log.txt"
set DOTNET_CLI_TELEMETRY_OPTOUT=1
set DOTNET_NOLOGO=1
echo Budget Board build started %date% %time% > "%LOG%"

set "DOTNET=dotnet"
where dotnet >nul 2>nul
if errorlevel 1 if exist "%ProgramFiles%\dotnet\dotnet.exe" set "DOTNET=%ProgramFiles%\dotnet\dotnet.exe"

"%DOTNET%" --list-sdks 2>nul | findstr /b "8." >nul
if not errorlevel 1 goto havesdk
echo Installing the .NET 8 SDK. Windows may ask you to allow it...
echo STEP: installing .NET 8 SDK with winget >> "%LOG%"
winget install --id Microsoft.DotNet.SDK.8 -e --silent --accept-source-agreements --accept-package-agreements >> "%LOG%" 2>&1
set "DOTNET=%ProgramFiles%\dotnet\dotnet.exe"
"%DOTNET%" --list-sdks 2>nul | findstr /b "8." >nul
if errorlevel 1 (
  echo STEP FAILED: the .NET 8 SDK still isn't installed >> "%LOG%"
  goto fail
)

:havesdk
"%DOTNET%" --list-sdks >> "%LOG%" 2>&1

echo Running tests...
echo STEP: tests >> "%LOG%"
"%DOTNET%" run --project tests\BudgetBoard.Tests -c Release >> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo Building BudgetBoard.exe (the first time takes a few minutes)...
echo STEP: publish >> "%LOG%"
"%DOTNET%" publish src\BudgetBoard -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -o publish >> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo BUILD OK >> "%LOG%"
echo.
echo Done: %~dp0publish\BudgetBoard.exe
explorer "%~dp0publish"
timeout /t 8 >nul
exit /b 0

:fail
echo BUILD FAILED >> "%LOG%"
echo.
echo The build didn't finish. Details are in build-log.txt.
timeout /t 15 >nul
exit /b 1
