/** Ask before closing the dedicated window while a survey is running. */
window.addEventListener('beforeunload', (event) => {
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/job', false);
    xhr.send();
    if (xhr.status !== 200) return;
    const job = JSON.parse(xhr.responseText);
    if (!job.running) return;
    const message = '調べている途中です。閉じると中断します。';
    event.preventDefault();
    event.returnValue = message;
    return message;
  } catch {
    /* server already gone */
  }
});
