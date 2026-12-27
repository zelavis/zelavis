const RELEASED_WITH_THE_FAULT = /^2\.0\.0-alpha\.(?:[1-9]|[1-3]\d|4[0-7])$/;

/**
 * Stops a Project. A Platform up to 2.0.0-alpha.47 now and then refuses, when the kernel is releasing any finished process
 * at that moment, and stops it when asked again; the fault is fixed since and cannot be in what those releases already
 * shipped. A test that prepares such a release asks again, as its owner would. Any later version has one try.
 */
export async function stopProject(client, id, version) {
  for (let attempt = 0; ; attempt++) {
    try { return await client.projects.stop(id); } catch (error) {
      if (attempt === 3 || !RELEASED_WITH_THE_FAULT.test(version) || !/process could not be stopped|Unverifiable kernel process identity/.test(error.message)) throw error;
      console.log(`NOTE: ${version} refused to stop ${id} (${error.message}) and is asked again.`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
