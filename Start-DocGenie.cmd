@echo off
setlocal
cd /d "%~dp0"
docker compose version >nul 2>&1
if errorlevel 1 (
  echo Install Docker Desktop with WSL 2, then open Docker Desktop and try again.
  pause
  exit /b 1
)
docker info >nul 2>&1
if errorlevel 1 (
  echo Start Docker Desktop and wait for its engine to finish launching, then try again.
  pause
  exit /b 1
)
if not exist ".env" (
  powershell -NoProfile -Command "$bytes = New-Object byte[] 32; $rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose(); $secret = [BitConverter]::ToString($bytes).Replace('-',''); (Get-Content -LiteralPath '.env.example' -Raw).Replace('JWT_SECRET=', ('JWT_SECRET=' + $secret)) | Set-Content -LiteralPath '.env' -Encoding ASCII"
  if errorlevel 1 goto failed
)
echo Starting DocGenie. The first build downloads dependencies and the embedding model.
docker compose up --build --detach --wait --wait-timeout 240
if errorlevel 1 goto failed
set "DOCGENIE_BROWSER_PORT=5080"
for /f "tokens=1,2 delims==" %%A in (.env) do if "%%A"=="DOCGENIE_PORT" set "DOCGENIE_BROWSER_PORT=%%B"
start "" "http://localhost:%DOCGENIE_BROWSER_PORT%"
exit /b 0
:failed
echo Startup failed. Review the messages above or run docker compose logs in this folder.
pause
exit /b 1
