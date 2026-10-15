"""Exercise macOS system Bash with a terminal, fake curl, and a temporary HOME."""
import os
import platform
import pty
import select
import signal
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
    fake.write_text('''#!/bin/bash
printf '%s\\n' "${@: -1}" >> "$HOME/requests"
case "${@: -1}" in
  */register)
    if [ -f "$HOME/fail-registration" ]; then printf 'Registration failed.\\n'; exit 22; fi
    printf 'Registered.\\n' ;; 
  */start) printf '12345678-1234-4123-8123-123456789abc\\n' ;;
  */heartbeat) printf '1\\n' ;;
  */stop) printf 'Stopped.\\n' ;;
esac
''')
    fake.chmod(0o700)
    script = home / 'shame.sh'
    script.write_text((ROOT / 'src/scripts/shame.sh').read_text().replace('__BASE_URL__', "'https://example.test'"))
    device_file = home / '.config/lock-reminder/device-id'
    failure = home / 'fail-registration'
    failure.touch()
    output = run(str(script), home, b'QA Coworker\n', .3, expected_exit=22)
    assert 'Registration failed.' in output, output
    assert not device_file.exists(), 'Failed registration must not leave a device file'
    assert 'https://example.test/api/start' not in (home / 'requests').read_text()
    failure.unlink()
    output = run(str(script), home, b'QA Coworker\n\n', .3)
    assert 'Your name on the shame board:' in output, output
    assert 'Counted shame:' in output, output
    assert 'Timer stopped.' in output, output
    device = device_file.read_text()
    assert len(device.strip()) == 36
    assert device_file.stat().st_mode & 0o777 == 0o600
    output = run(str(script), home, b'\n', 2.3)
    assert 'Your name on the shame board:' not in output, output
    assert 'Counted shame:' in output, output
    assert 'Timer stopped.' in output, output
    assert device_file.read_text() == device
    requests = (home / 'requests').read_text().splitlines()
    assert requests.count('https://example.test/api/register') == 2  # Failed attempt + successful first run.
    assert requests.count('https://example.test/api/start') == 2
    assert requests.count('https://example.test/api/heartbeat') >= 3
    assert requests.count('https://example.test/api/stop') == 2
    assert requests[-1] == 'https://example.test/api/stop'
    print('First-run registration, failure recovery, repeat runs, heartbeat loop, Enter, and cleanup passed.')
