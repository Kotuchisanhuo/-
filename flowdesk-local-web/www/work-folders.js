'use strict';

// The folders people keep their work files in (Schema v2 constraint work-folders): in the data
// folder under "files", one inside the other as the rows are, each named after its row. This
// asks the server where the folder of a row is, has it shown in Explorer (made first when it is
// not there any more; a row gets its folder when it is made), and has every folder that is
// missing made at once.
window.createFlowDeskWorkFolders = function createFlowDeskWorkFolders({ t, api, run, message, getMemberId }) {
  const query = values => new URLSearchParams(values).toString();
  // Where the folder of a row is: { state: ok | missing | duplicate, path, stale, bug, paths }.
  const status = (entity, id) => api(`/api/work-folders?${query({ memberId: getMemberId(), entity, id })}`);
  // What is said about the folder besides its path; nothing when there is nothing to say.
  function describe(found) {
    if (!found) return t('workFolder.unknown');
    if (found.state === 'missing') return t('workFolder.none');
    if (found.state === 'duplicate') return t('workFolder.duplicate');
    return found.stale ? t('workFolder.stale') : '';
  }
  // Shows the folder of a row in Explorer. Where the app runs without opening windows (a
  // preview), the path is said instead.
  async function open(node) {
    let answer = null;
    await run(async () => {
      answer = await api('/api/work-folders/open', { method: 'POST', body: { memberId: getMemberId(), entity: node.kind, id: node.record.id } });
      const key = answer.opened ? (answer.created ? 'workFolder.madeAndOpened' : 'workFolder.opened')
        : answer.created ? 'workFolder.made' : 'workFolder.notOpened';
      message(t(key, { path: answer.path }));
    });
    return answer;
  }
  // Makes the folders that are missing, for every title the member can edit and everything below
  // it. A row gets its folder when it is made, so this is for folders that were taken away since.
  async function createAll() {
    await run(async () => {
      const answer = await api('/api/work-folders/create', { method: 'POST', body: { memberId: getMemberId() } });
      const problems = answer.problems.length;
      message(t(problems ? 'workFolder.madeAllProblems' : 'workFolder.madeAll', { made: answer.made, kept: answer.kept, problems }), problems > 0);
    });
  }
  return { status, describe, open, createAll };
};
