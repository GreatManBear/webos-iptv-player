import { answerPoster, type PosterReply, type PosterRequest } from '../services/poster-shrink';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PosterRequest>) => void) | null;
  postMessage(reply: PosterReply): void;
};

scope.onmessage = event => {
  void answerPoster(event.data).then(reply => { scope.postMessage(reply); });
};
