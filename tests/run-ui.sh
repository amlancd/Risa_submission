#!/bin/bash
# Starts the mock model and the app, runs the browser test, then stops both.
cd "$(dirname "$0")/.."
MOCK_PORT=3112 node tests/mock-gemini.mjs > /dev/null 2>&1 & MOCK=$!
PORT=3111 GEMINI_API_KEY=test-key GEMINI_API_BASE=http://localhost:3112 GEMINI_TIMEOUT_MS=2000 node dev-server.mjs > /dev/null 2>&1 & APP=$!
sleep 1.5
python3 tests/ui_test.py; CODE=$?
kill $MOCK $APP 2>/dev/null
exit $CODE
