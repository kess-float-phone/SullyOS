"""Convert a JSON batch of UI text runs only; no source files or network."""
import json
import sys
from importlib.metadata import version

from opencc import OpenCC


def main():
    # Byte I/O keeps Chinese and supplementary Unicode working with Windows pipes.
    texts = json.loads(sys.stdin.buffer.read().decode('utf-8'))
    config = 's2twp.json'
    converter = OpenCC(config)
    result = {'config': config, 'version': version('OpenCC'),
              'texts': [converter.convert(text) for text in texts]}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode('utf-8'))


if __name__ == '__main__':
    main()
