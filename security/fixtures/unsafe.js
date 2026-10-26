// Intentional gate-test fixture; never imported by application code.
const express = require('express');
const { exec } = require('node:child_process');
const app = express();
app.get('/fixture', (request, response) => {
  exec(request.query.command, (error, stdout) => response.send(stdout));
});
