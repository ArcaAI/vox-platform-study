export const modelResidencyKeys = {
  root: ['model-residency'] as const,
  catalogue: () => [...modelResidencyKeys.root, 'catalogue'] as const,
  readiness: () => [...modelResidencyKeys.root, 'readiness'] as const,
  history: (service: string, modelKey: string) => [...modelResidencyKeys.root, 'history', service, modelKey] as const,
  vllm: () => [...modelResidencyKeys.root, 'vllm'] as const,
  vllmPlacement: () => [...modelResidencyKeys.root, 'vllm', 'placement'] as const,
};
