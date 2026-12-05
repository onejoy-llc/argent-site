#!/bin/zsh
# ダブルクリックでサーバーを起動し、マスター管理画面を開きます
cd "$(dirname "$0")"
( sleep 1.5; open "http://localhost:8841/master/" ) &
node server.js
