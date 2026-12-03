import argparse,time,logging
from .plans import deliver_once
def main():
    parser=argparse.ArgumentParser();parser.add_argument('--once',action='store_true');args=parser.parse_args()
    while True:
        try:deliver_once()
        except Exception:
            logging.error('Notification delivery failed; uncommitted batch will retry')
            if args.once:raise
        if args.once:return
        time.sleep(2)
if __name__=='__main__':main()
