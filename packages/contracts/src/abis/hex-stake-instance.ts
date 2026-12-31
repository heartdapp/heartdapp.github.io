export const hexStakeInstanceAbi = [
  {
    name: "create",
    type: "function",
    inputs: [
      {
        name: "stakeLength",
        type: "uint256",
        internalType: "uint256",
      },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "destroy",
    type: "function",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "goodAccounting",
    type: "function",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "initialize",
    type: "function",
    inputs: [
      {
        name: "hexAddress",
        type: "address",
        internalType: "address",
      },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "share",
    type: "function",
    inputs: [],
    outputs: [
      {
        name: "stake",
        type: "tuple",
        components: [
          {
            name: "stakeId",
            type: "uint40",
            internalType: "uint40",
          },
          {
            name: "stakeShares",
            type: "uint72",
            internalType: "uint72",
          },
          {
            name: "lockedDay",
            type: "uint16",
            internalType: "uint16",
          },
          {
            name: "stakedDays",
            type: "uint16",
            internalType: "uint16",
          },
        ],
        internalType: "struct HEXStakeMinimal",
      },
      {
        name: "mintedDays",
        type: "uint16",
        internalType: "uint16",
      },
      {
        name: "launchBonus",
        type: "uint8",
        internalType: "uint8",
      },
      {
        name: "loanStart",
        type: "uint16",
        internalType: "uint16",
      },
      {
        name: "loanedDays",
        type: "uint16",
        internalType: "uint16",
      },
      {
        name: "interestRate",
        type: "uint32",
        internalType: "uint32",
      },
      {
        name: "paymentsMade",
        type: "uint8",
        internalType: "uint8",
      },
      {
        name: "isLoaned",
        type: "bool",
        internalType: "bool",
      },
    ],
    stateMutability: "view",
  },
  {
    name: "stakeDataFetch",
    type: "function",
    inputs: [],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          {
            name: "stakeId",
            type: "uint40",
            internalType: "uint40",
          },
          {
            name: "stakedHearts",
            type: "uint72",
            internalType: "uint72",
          },
          {
            name: "stakeShares",
            type: "uint72",
            internalType: "uint72",
          },
          {
            name: "lockedDay",
            type: "uint16",
            internalType: "uint16",
          },
          {
            name: "stakedDays",
            type: "uint16",
            internalType: "uint16",
          },
          {
            name: "unlockedDay",
            type: "uint16",
            internalType: "uint16",
          },
          {
            name: "isAutoStake",
            type: "bool",
            internalType: "bool",
          },
        ],
        internalType: "struct HEXStake",
      },
    ],
    stateMutability: "view",
  },
  {
    name: "update",
    type: "function",
    inputs: [
      {
        name: "_share",
        type: "tuple",
        components: [
          {
            name: "_stake",
            type: "tuple",
            components: [
              {
                name: "stakeId",
                type: "uint40",
                internalType: "uint40",
              },
              {
                name: "stakeShares",
                type: "uint72",
                internalType: "uint72",
              },
              {
                name: "lockedDay",
                type: "uint16",
                internalType: "uint16",
              },
              {
                name: "stakedDays",
                type: "uint16",
                internalType: "uint16",
              },
            ],
            internalType: "struct HEXStakeMinimal",
          },
          {
            name: "_mintedDays",
            type: "uint256",
            internalType: "uint256",
          },
          {
            name: "_launchBonus",
            type: "uint256",
            internalType: "uint256",
          },
          {
            name: "_loanStart",
            type: "uint256",
            internalType: "uint256",
          },
          {
            name: "_loanedDays",
            type: "uint256",
            internalType: "uint256",
          },
          {
            name: "_interestRate",
            type: "uint256",
            internalType: "uint256",
          },
          {
            name: "_paymentsMade",
            type: "uint256",
            internalType: "uint256",
          },
          {
            name: "_isLoaned",
            type: "bool",
            internalType: "bool",
          },
        ],
        internalType: "struct ShareCache",
      },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;
