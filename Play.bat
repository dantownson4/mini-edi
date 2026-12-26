@echo off
rem Starts the Mini EDI local server (with live ADS-B & METAR proxy) and opens it in your browser.
cd /d "%~dp0"
python tools\serve.py --open
pause
