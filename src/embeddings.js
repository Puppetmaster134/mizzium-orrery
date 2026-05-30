class NotImplementedError extends Error {}

async function encodeComboQuery(cardOracleText) {
  throw new NotImplementedError(
    'encodeComboQuery is not implemented. Provide a Qwen embedding call here.'
  );
}

module.exports = { encodeComboQuery };
