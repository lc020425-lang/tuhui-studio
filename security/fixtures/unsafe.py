# Intentional gate-test fixture; never imported by application code.
import subprocess


def unsafe(user_input):
    return subprocess.run('echo ' + user_input, shell=True)
