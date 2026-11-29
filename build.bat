@echo off
rem Builds BudgetBoard.exe: one standalone file that needs no .NET install to run.
setlocal
cd /d "%~dp0"

where dotnet >nul 2>nul
if errorlevel 1 (
  echo The .NET 8 SDK isn't installed. Download it from https://dotnet.microsoft.com/download/dotnet/8.0
  echo ^(choose "SDK 8.0.x", Windows x64^), install it, then double-click build.bat again.
  pause
  exit /b 1
)

rem Rebuild the page only if Python is available; a built copy is already included.
where python >nul 2>nul
if not errorlevel 1 python ui\build.py

echo.
where node >nul 2>nul
if not errorlevel 1 (
  echo Running logic tests...
  node --test tests\ui\logic.test.mjs
  if errorlevel 1 (
    echo Logic tests failed, so nothing was built.
    pause
    exit /b 1
  )
)

echo Running Core tests...
dotnet run --project tests\BudgetBoard.Tests -c Release
if errorlevel 1 (
  echo Tests failed, so nothing was built.
  pause
  exit /b 1
)

echo.
echo Building Budget Board...
dotnet publish src\BudgetBoard -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -o publish
if errorlevel 1 (
  echo The build failed. The messages above say why.
  pause
  exit /b 1
)

echo.
echo Done: %~dp0publish\BudgetBoard.exe
explorer "%~dp0publish"
pause
