/** The script runs in Google's servers. It signs the body the same way Stripe does. */
export const generateGoogleFormScript = (
  webhookUrl: string,
  secret: string,
) => `var WEBHOOK_URL = ${JSON.stringify(webhookUrl)};
var SECRET = ${JSON.stringify(secret)};

function onFormSubmit(e) {
  var formResponse = e.response;
  var responses = {};
  formResponse.getItemResponses().forEach(function (item) {
    responses[item.getItem().getTitle()] = item.getResponse();
  });

  var body = JSON.stringify({
    formId: e.source.getId(),
    formTitle: e.source.getTitle(),
    responseId: formResponse.getId(),
    timestamp: formResponse.getTimestamp(),
    respondentEmail: formResponse.getRespondentEmail(),
    responses: responses
  });

  // Flow ignores repeats of the same response, so trying again is safe.
  for (var attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) Utilities.sleep(1000 * Math.pow(2, attempt));
    try {
      var status = UrlFetchApp.fetch(WEBHOOK_URL, {
        method: 'post',
        contentType: 'application/json',
        payload: body,
        headers: { 'x-flow-signature': sign(body) },
        muteHttpExceptions: true
      }).getResponseCode();
      if (status < 500 && status !== 429) {
        if (status !== 200) console.error('Flow refused the response: ' + status);
        return;
      }
    } catch (error) {
      console.error('Could not reach Flow:', error);
    }
  }
}

function sign(body) {
  var timestamp = Math.floor(Date.now() / 1000);
  var bytes = Utilities.computeHmacSha256Signature(timestamp + '.' + body, SECRET, Utilities.Charset.UTF_8);
  var hex = bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  return 't=' + timestamp + ',v1=' + hex;
}
`;
