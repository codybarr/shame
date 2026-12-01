"""Exercise macOS system Bash with a terminal, fake curl, and a temporary HOME."""
import os
import platform
import pty
import select
import signal
import subprocess
import tempfile
import time
from pathlib import Path

if platform.system() != 'Darwin':
    raise SystemExit('macOS only')

ROOT = Path(__file__).resolve().parent.parent


def run(script, home, answer, delay, expected_exit=0):
    pid, fd = pty.fork()
    if pid == 0:
        os.environ['HOME'] = str(home)
        os.environ['PATH'] = str(home / 'bin') + ':' + os.environ['PATH']
        # Never fall back to the tester's real agent keys; only to the test's own agent.
        os.environ.pop('SSH_AUTH_SOCK', None)
        if 'SHAME_TEST_AGENT' in os.environ:
            os.environ['SSH_AUTH_SOCK'] = os.environ['SHAME_TEST_AGENT']
        # Stdin is a file, not the terminal, just like curl | bash.
        input_fd = os.open(script, os.O_RDONLY)
        os.dup2(input_fd, 0)
        os.close(input_fd)
        os.execv('/bin/bash', ['bash'])
    output = b''
    begin = time.monotonic()
    sent = False
    eof = False
    try:
        while time.monotonic() - begin < 10:
            if not sent and time.monotonic() - begin > delay:
                os.write(fd, answer)
                sent = True
            if select.select([fd], [], [], .1)[0]:
                try:
                    block = os.read(fd, 4096)
                except OSError:
                    eof = True
                    break
                if not block:
                    eof = True
                    break
                output += block
            done, status = os.waitpid(pid, os.WNOHANG)
            if done:
                assert os.waitstatus_to_exitcode(status) == expected_exit, output.decode()
                return output.decode()
        done, status = os.waitpid(pid, 0 if eof else os.WNOHANG)
        if not done:
            os.kill(pid, signal.SIGTERM)
            os.waitpid(pid, 0)
            raise AssertionError('Script timed out: ' + output.decode())
        assert os.waitstatus_to_exitcode(status) == expected_exit, output.decode()
        return output.decode()
    finally:
        os.close(fd)


with tempfile.TemporaryDirectory(prefix='shame-test-') as directory:
    home = Path(directory)
    (home / 'bin').mkdir()
    fake = home / 'bin/curl'
    # Logs each URL and saves the signature shame.sh would send, so the test can verify it.
    fake.write_text('''#!/bin/bash
printf '%s\\n' "${@: -1}" >> "$HOME/requests"
for arg in "$@"; do
  case "$arg" in signature@*) cp "${arg#signature@}" "$HOME/sent.sig" ;; email=*) printf '%s\\n' "${arg#email=}" > "$HOME/sent-email" ;; esac
done
case "${@: -1}" in
  */challenge) printf '%064d\\n' 7 ;;
  */start) printf '12345678-1234-4123-8123-123456789abc\\n' ;;
  */heartbeat) printf '1\\n' ;;
  */stop) printf 'Stopped.\\n' ;;
esac
''')
    fake.chmod(0o700)
    script = home / 'shame.sh'
    script.write_text((ROOT / 'src/scripts/shame.sh').read_text().replace('__BASE_URL__', "'https://example.test'"))

    output = run(str(script), home, b'\n', .3, expected_exit=1)
    assert 'No SSH key found' in output, output
    assert not (home / 'requests').exists(), 'No requests without a key'

    (home / '.ssh').mkdir(mode=0o700)
    key = home / '.ssh/id_ed25519'
    subprocess.run(['ssh-keygen', '-q', '-N', '', '-t', 'ed25519', '-C', 'qa.coworker@example.test', '-f', str(key)], check=True)
    output = run(str(script), home, b'\n', 1.3)
    assert 'Counted shame:' in output, output
    assert 'Timer stopped.' in output, output
    assert (home / 'sent-email').read_text().strip() == 'qa.coworker@example.test'
    allowed = home / 'allowed_signers'
    allowed.write_text('qa ' + (home / '.ssh/id_ed25519.pub').read_text())
    subprocess.run(['ssh-keygen', '-Y', 'verify', '-f', str(allowed), '-I', 'qa', '-n', 'lightcast-shame', '-s', str(home / 'sent.sig')],
                   input=b'0' * 63 + b'7', check=True, capture_output=True)
    assert not list(home.glob('.config/lock-reminder/*')), 'No local credential file is written'

    requests = (home / 'requests').read_text().splitlines()
    assert requests[:2] == ['https://example.test/api/challenge', 'https://example.test/api/start'], requests
    assert requests.count('https://example.test/api/heartbeat') >= 1
    assert requests[-1] == 'https://example.test/api/stop'

    # Agent-only keys (no files in ~/.ssh) sign through ssh-agent.
    (home / 'sent.sig').unlink()
    agent_key = home / 'agent_key'
    key.rename(agent_key)
    (home / '.ssh/id_ed25519.pub').rename(home / 'agent_key.pub')
    socket = home / 'agent.sock'
    agent = subprocess.Popen(['ssh-agent', '-D', '-a', str(socket)], stdout=subprocess.DEVNULL)
    try:
        for _ in range(50):
            if socket.exists():
                break
            time.sleep(.1)
        subprocess.run(['ssh-add', '-q', str(agent_key)], env={**os.environ, 'SSH_AUTH_SOCK': str(socket)}, check=True)
        os.environ['SHAME_TEST_AGENT'] = str(socket)
        output = run(str(script), home, b'\n', 1.3)
        assert 'Counted shame:' in output, output
        subprocess.run(['ssh-keygen', '-Y', 'verify', '-f', str(allowed), '-I', 'qa', '-n', 'lightcast-shame', '-s', str(home / 'sent.sig')],
                       input=b'0' * 63 + b'7', check=True, capture_output=True)
    finally:
        agent.terminate()
    print('Missing key, file and agent signing, signature validity, heartbeat loop, Enter, and cleanup passed.')
