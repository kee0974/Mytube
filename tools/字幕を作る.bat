@echo off
chcp 65001 >NUL
where python >NUL 2>NUL
if errorlevel 1 (
  echo Python is not installed. Install it from https://www.python.org/downloads/ and try again.
  pause
  exit /b 1
)
python "%~dp0make_subtitles.py" %*
pause
