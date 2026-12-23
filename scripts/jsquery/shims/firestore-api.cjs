// `@google-cloud/firestore-api` root without the 1.4 MB static protos.js and the admin client. Firestore only reads `.v1.FirestoreClient`
// (and `.protos` lazily, for typings).
module.exports = {
  v1: { FirestoreClient: require('FSAPI_DIR/v1/firestore_client.js').FirestoreClient },
  protos: {},
}
