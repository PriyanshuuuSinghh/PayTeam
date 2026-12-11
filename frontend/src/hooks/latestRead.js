// A page owns its request; replacing or leaving the page cancels the old read.
export function createLatestRead() {
  let active = null;

  function cancel() {
    active?.controller.abort();
    active = null;
  }

  function run(load, commit, { replace = true } = {}) {
    if (active && !replace) return active.promise;
    cancel();

    const controller = new AbortController();
    const request = { controller };
    active = request;

    request.promise = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return { aborted: true };

      let result;
      try {
        const data = await load(controller.signal);
        result = { data };
      } catch (error) {
        result = { error };
      }

      if (active !== request || controller.signal.aborted) {
        return { aborted: true };
      }

      active = null;
      commit(result);
      return result;
    });

    return request.promise;
  }

  return { run, cancel };
}
