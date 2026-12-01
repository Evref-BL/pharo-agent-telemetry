// The library of the PLexus the catalog's tests run: the codes it refuses
// with, unless STUB_PLEXUS_NO_CODES asks for a release that lists none.
export const refusalCodes = process.env.STUB_PLEXUS_NO_CODES ? undefined : ["invalid-name", "no-such-image", "unknown-template", "no-image-running"];
